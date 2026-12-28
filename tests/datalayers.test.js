'use strict';
// The credits the data layers put on the map (js/datalayers.js): a layer credits its source while it is on and takes
// that credit back when it goes off, a credit several layers share stays until the last of them is off, and a service
// the user added is credited with what the service itself declares - its words alone, inside one element of the app's
// own - or with the name it was added under, or with the host it came from. The real module runs in a sandbox with a
// stub map whose credits control counts each text as the map library's does.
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
  // A remove of a text that is not up is ignored by the library and counted below zero here, so a removal too many
  // shows up: on the real control it would take a shared credit off a layer that still needs it.
  const counts = new Map(), calls = [];
  const attributionControl = {
    addAttribution(t) { if (!t) return; counts.set(t, (counts.get(t) || 0) + 1); calls.push('+' + t); },
    removeAttribution(t) { if (!t) return; counts.set(t, (counts.get(t) || 0) - 1); calls.push('-' + t); }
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
    getBearing: () => 0, getPitch: () => 0,
    getZoom: () => 10, getBounds: () => ({ getSouth: () => 39, getNorth: () => 41, getWest: () => -101, getEast: () => -99 }),
    viewBounds: () => ({ getSouth: () => 39, getNorth: () => 41, getWest: () => -101, getEast: () => -99 }), // flat, the view itself
    removeLayer() {}, getSize: () => ({ x: 800, y: 600 })
  };
  const L = {
    featureGroup: () => group(),
    latLngBounds: (a, b) => ({ a, b, contains: () => true, intersects: () => true }),
    // What a band symbol is made of: lines along an area's outline (the drawing itself is the map kit's).
    polyline: (latlngs, options) => ({ latlngs, options }),
    latLng: (lat, lng) => ({ lat, lng }),
    canvas: options => ({ options }),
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
    isLatLng: v => !!v && typeof v === 'object' && 'lat' in v && 'lng' in v,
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
  const refresh = A.refresh;
  A.refresh = () => {};          // what is drawn is another test's question; the credits are this one's
  A.refreshSoon = () => {};
  A.buildSets();

  return {
    A, MB, ctx, refresh, services, fetched, calls, counts, events,
    // the credits on the map now, as the control would show them
    shown: () => [...counts.keys()].filter(k => counts.get(k) > 0),
    countOf: t => counts.get(t) || 0,
    // every count, so a text taken off more often than it was put up shows up as well as one left behind
    negative: () => [...counts.keys()].filter(k => counts.get(k) < 0)
  };
}

const CUSTOM = 'https://gis.example.com/arcgis/rest/services/Pads/FeatureServer/0';
const custom = extra => Object.assign({ id: 'pads', name: 'Launch pads', url: CUSTOM, color: '#ff44aa', minZoom: 8 }, extra || {});
// How a service's own words reach the map: its text alone, in the one element the app puts around it.
const bdi = text => '<bdi>' + text + '</bdi>';

/* ---------------------------------------------------------------- on, off, and off again */

test('a layer whose far edge a steep tilt left out says so beside its count', async () => {
  const { A } = makeData();
  const ds = A.sets.fria;
  assert.equal(A.shownText(ds, '12 in view'), '12 in view');
  ds.farCut = true;
  assert.match(A.shownText(ds, '12 in view'), /^12 in view \(not at the far edge/);
});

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
  // with another layer of the same source on throughout: a removal too many would take the credit off that one
  const app = makeData();
  await app.A.enable('stadiums');
  await app.A.enable('fria');
  await app.A.enable('fria');
  assert.equal(app.countOf(FAA_CREDIT), 2, 'the second enable is no second credit');
  app.A.disable('fria');
  app.A.disable('fria');
  assert.equal(app.countOf(FAA_CREDIT), 1, 'and the second disable takes nothing from the layer still on');
  assert.deepEqual(app.shown(), [FAA_CREDIT], 'whose credit is still up');
  assert.deepEqual(app.negative(), [], 'nothing was taken off that was never put up');

  // and with nothing else on, the second disable is not a second removal either
  const alone = makeData();
  await alone.A.enable('fria');
  alone.A.disable('fria');
  alone.A.disable('fria');
  assert.deepEqual(alone.shown(), [], 'the credit is off the map');
  assert.deepEqual(alone.negative(), [], 'and was taken off once, not twice');
});

/* ---------------------------------------------------------------- a project opened and switched */

test('data credits: a project that has the layers off takes their credits off the map', async () => {
  const app = makeData();
  app.A.applyState();                                   // the first project: the border overlays are on by default
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(app.shown(), [ESRI_CREDIT], 'the defaults are on and credited');
  assert.equal(app.countOf(ESRI_CREDIT), 2, 'once for each of the two overlays');

  // the next project has one of them off (as js/app.js does it on 'project'); the same state applied again changes
  // nothing, and the overlay that is still on keeps its credit
  app.MB.state.dataLayers = { countries: { on: false, off: [] } }; // (admin1 is not listed: its own default keeps it on)
  app.A.applyState();
  app.A.applyState();
  assert.deepEqual(app.shown(), [ESRI_CREDIT], 'the overlay that is still on is still credited');
  assert.equal(app.countOf(ESRI_CREDIT), 1, 'once, by the one layer that needs it');
  assert.deepEqual(app.negative(), [], 'nothing was taken off that was never put up');

  // and a project with both of them off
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
  assert.deepEqual(app.shown(), [bdi('City of Example, 2026')], 'what the service says about itself, and nothing else');
  app.A.disable('custom:pads');
  assert.deepEqual(app.shown(), [], 'and the credit goes with the layer');
});

test('data credits: a declared credit is shown as text, whitespace collapsed and cut to 60 characters', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '  <img src=x onerror=alert(1)> City of\n\tX  ', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  const credit = app.shown()[0];
  assert.equal(credit, bdi('&lt;img src=x onerror=alert(1)&gt; City of X'), 'escaped, and its whitespace collapsed');
  assert.ok(!/<img/.test(credit), 'no element of the service\'s own reaches the page: ' + credit);

  // 60 characters, so that the base map's own credit stays in view beside it
  const long = makeData({ services: [custom()] });
  long.services[CUSTOM] = { name: 'Pads', copyrightText: 'A'.repeat(300), editingInfo: { dataLastEditDate: 1 } };
  await long.A.enable('custom:pads');
  assert.equal(long.shown()[0], bdi('A'.repeat(59) + '…'), 'a long credit is cut to 60 characters');

  // counted in characters, not in code units: a pair is never cut in half (half of one is not even text)
  const pairs = makeData({ services: [custom()] });
  pairs.services[CUSTOM] = { name: 'Pads', copyrightText: '🛰'.repeat(400), editingInfo: { dataLastEditDate: 1 } };
  await pairs.A.enable('custom:pads');
  assert.equal(pairs.shown()[0], bdi('🛰'.repeat(59) + '…'), 'cut between two of them');
  assert.equal(pairs.A.sets['custom:pads'].meta.copyright, '🛰'.repeat(299) + '…', 'and what is stored is cut the same way');
});

test('data credits: the marks that reorder a line are not words and never reach the credits', async () => {
  // U+202E and the isolates would turn the rest of the one-line credits strip around, the base map's own with it
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'City \u202eof\u2066 Ex\u0007ample\u2069', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('City of Example')], 'the words alone');

  // the same cleaning for a name, which a project file can carry
  const named = makeData({ services: [custom({ name: '\u202eGniltnamsid' })] });
  named.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await named.A.enable('custom:pads');
  assert.deepEqual(named.shown(), [bdi('Gniltnamsid')]);
});

test('data credits: a tab or a newline inside a name is a word break, not a character to drop', async () => {
  const app = makeData({ services: [custom({ name: 'North\tRidge\nSite' })] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('North Ridge Site')], 'read as the words it is');
});

test('data credits: a declaration of nothing but invisible characters falls back to the name, and that to the host', async () => {
  // zero-width characters and an embedding: a credit of nothing at all, which must not stand in for the name
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '\u200b\u2060\u202a\u202c \t', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('Launch pads')], 'the name it was added under');

  // and a name of nothing but those falls through to the host
  const empty = makeData({ services: [custom({ name: '\u200b\u202e' })] });
  empty.services[CUSTOM] = { name: 'Pads', copyrightText: '\u2060', editingInfo: { dataLastEditDate: 1 } };
  await empty.A.enable('custom:pads');
  assert.deepEqual(empty.shown(), [bdi('gis.example.com')], 'where it comes from');
});

test('data credits: a declaration a reader would see nothing of falls through, whatever it is made of', async () => {
  // Characters the clean-up leaves in place because they belong inside words - a direction mark, a joiner, a soft
  // hyphen, a filler, a blank that is not whitespace - but which on their own show a reader an empty credit.
  const nothings = ['\u200e', '\u200f', '\u200d', '\u00ad', '\u3164', '\u2800', '\u2061', '\ufeff', '\u180e', '\ufe0f',
    '\u{e0061}', '\u200e \u00ad\u200d', '\u0085', '\u061c',
    // the fillers, the variation selectors and the other format characters, each on its own
    '\u115f', '\u1160', '\u17b4', '\u17b5', '\u206a', '\u206b', '\u206c', '\u206d', '\u206e', '\u206f', '\ufe00', '\ufe0e',
    // and the ones no class of the app's own held before: the combining grapheme joiner, the Mongolian selectors,
    // the halfwidth filler, the interlinear annotation and object replacement characters, the musical ties and the
    // last of the tag characters
    '\u034f', '\u180b', '\u180c', '\u180d', '\u180f', '\u2065', '\uffa0', '\ufff0', '\ufff8', '\ufffc',
    '\u{1bca0}', '\u{1d173}', '\u{1d17a}', '\u{e01f0}', '\u{e0fff}'];
  for (const text of nothings) {
    const app = makeData({ services: [custom()] });
    app.services[CUSTOM] = { name: 'Pads', copyrightText: text, editingInfo: { dataLastEditDate: 1 } };
    await app.A.enable('custom:pads');
    assert.deepEqual(app.shown(), [bdi('Launch pads')], JSON.stringify(text) + ': the name it was added under');

    // and such a name falls through to the host in its turn
    const named = makeData({ services: [custom({ name: text })] });
    named.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
    await named.A.enable('custom:pads');
    assert.deepEqual(named.shown(), [bdi('gis.example.com')], JSON.stringify(text) + ': and a name of it is no name');
  }

  // but any of them between the words stays where it was written (at either end they are cut away: see the run test
  // below, and the <bdi> around the credit does what a mark there would)
  const kept = makeData({ services: [custom()] });
  kept.services[CUSTOM] = { name: 'Pads', copyrightText: 'City\u200e of\u00ad X', editingInfo: { dataLastEditDate: 1 } };
  await kept.A.enable('custom:pads');
  assert.deepEqual(kept.shown(), [bdi('City\u200e of\u00ad X')], 'the text as it was written');
});

test('data credits: the direction mark kept from a run is the one the layout follows', async () => {
  // A mark is a strong character: the first strong character of the credit sets its direction (the Unicode
  // bidirectional algorithm, P2 and P3), so at the front it is the first of a run that decides and not the last.
  // At the end it is the first of that run as well: the neutrals before it are weighed against it (N1, N2), and
  // the marks beyond it govern nothing.
  const cases = [
    ['\u200e'.repeat(400) + '\u200fSurvey 2026 \u05d0\u05d1\u05d2', '\u200eSurvey 2026 \u05d0\u05d1\u05d2', 'left-to-right marks first: the words read as written'],
    ['\u200f'.repeat(400) + '\u200eSurvey 2026 \u05d0\u05d1\u05d2', '\u200fSurvey 2026 \u05d0\u05d1\u05d2', 'right-to-left marks first: that is what the text says'],
    ['\u200e\u200f\u200e\u200fCity of Example', '\u200eCity of Example', 'the first of a mixed run, however short'],
    ['abc \u05d0\u05d1\u05d2!\u200f' + '\u200e'.repeat(400), 'abc \u05d0\u05d1\u05d2!\u200f', 'at the end, the one the "!" is weighed against'],
    ['abc \u05d0\u05d1\u05d2!\u200e\u200f\u200f', 'abc \u05d0\u05d1\u05d2!\u200e', 'the first of the run at the end, not the last']
  ];
  for (const [declared, want, what] of cases) {
    const app = makeData({ services: [custom()] });
    app.services[CUSTOM] = { name: 'Pads', copyrightText: declared, editingInfo: { dataLastEditDate: 1 } };
    await app.A.enable('custom:pads');
    assert.deepEqual(app.shown(), [bdi(want)], what);
    assert.equal(app.A.sets['custom:pads'].meta.copyright, want, what + ': and the copy kept for the service');
  }
});

test('data credits: a credit ending in an unseen character written as a surrogate pair is cut whole', async () => {
  // Several of these characters are a pair of code units: read one at a time, the low half alone is no character
  // of the set, so the walk back over the end of a text would stop on it and leave half a character standing.
  const tag = '\u{e0061}', musical = '\u{1d173}'; // a tag character and a musical tie, both outside the basic plane
  const cases = [
    ['City of Example' + tag, 'City of Example'],
    ['City of Example' + tag.repeat(50), 'City of Example'],
    ['City of Example' + tag + '\u200f' + tag, 'City of Example\u200f'],
    [tag + 'City of Example', 'City of Example'],
    ['City of Example' + musical + tag, 'City of Example'],
    ['City of Example' + tag + ' \u00ad', 'City of Example']
  ];
  for (const [declared, want] of cases) {
    const app = makeData({ services: [custom()] });
    app.services[CUSTOM] = { name: 'Pads', copyrightText: declared, editingInfo: { dataLastEditDate: 1 } };
    await app.A.enable('custom:pads');
    assert.deepEqual(app.shown(), [bdi(want)], JSON.stringify(declared));
    assert.equal(app.A.sets['custom:pads'].meta.copyright, want, JSON.stringify(declared) + ': and the copy kept');
  }

  // and a text of nothing but such characters is no credit at all
  const empty = makeData({ services: [custom()] });
  empty.services[CUSTOM] = { name: 'Pads', copyrightText: tag.repeat(10), editingInfo: { dataLastEditDate: 1 } };
  await empty.A.enable('custom:pads');
  assert.deepEqual(empty.shown(), [bdi('Launch pads')], 'the name it was added under');
});

test('data credits: a run of unseen characters never crowds the words out of a credit', async () => {
  // They are kept where they stand inside a text, so a long run of them at either end would fill the 60 characters
  // shown on the map - and the 300 kept for the service - leaving a reader nothing but the mark that says it was cut.
  // (one direction mark at an end is kept where the text had one there - it is what decides which way the words
  // beside it run - and the rest of the run goes with the others)
  const marks = '\u200e'.repeat(400), joiners = '\u200d'.repeat(70);
  const cases = [
    [marks + 'City of Example', '\u200eCity of Example', 'a run before the words'],
    ['City of Example' + marks, 'City of Example\u200e', 'a run after them'],
    [marks + 'City of Example' + marks, '\u200eCity of Example\u200e', 'one at either end'],
    [joiners + 'City of Example', 'City of Example', 'joiners before them'],
    [joiners + 'City of Example' + joiners, 'City of Example', 'joiners either side: nothing of them is kept'],
    ['  ' + marks + ' \u00ad City of Example \u200f ', '\u200eCity of Example\u200f', 'a run of several kinds, whitespace and all']
  ];
  for (const [declared, words, what] of cases) {
    const app = makeData({ services: [custom()] });
    app.services[CUSTOM] = { name: 'Pads', copyrightText: declared, editingInfo: { dataLastEditDate: 1 } };
    await app.A.enable('custom:pads');
    assert.deepEqual(app.shown(), [bdi(words)], what + ': the words are what is shown');
    assert.equal(app.A.sets['custom:pads'].meta.copyright, words, what + ': and what is kept for the service');
  }

  // and a text of nothing but such a run is no credit at all, however long it is: the name is used, and a name like
  // that falls through to the host in its turn
  const empty = makeData({ services: [custom()] });
  empty.services[CUSTOM] = { name: 'Pads', copyrightText: marks, editingInfo: { dataLastEditDate: 1 } };
  await empty.A.enable('custom:pads');
  assert.deepEqual(empty.shown(), [bdi('Launch pads')], 'the name it was added under');
  assert.equal(empty.A.sets['custom:pads'].meta.copyright, '', 'and nothing is kept for it');

  const named = makeData({ services: [custom({ name: joiners + 'Depot' })] });
  named.services[CUSTOM] = { name: 'Pads', copyrightText: marks, editingInfo: { dataLastEditDate: 1 } };
  await named.A.enable('custom:pads');
  assert.deepEqual(named.shown(), [bdi('Depot')], 'a name with such a run before it is still that name');

  const host = makeData({ services: [custom({ name: marks })] });
  host.services[CUSTOM] = { name: 'Pads', copyrightText: joiners, editingInfo: { dataLastEditDate: 1 } };
  await host.A.enable('custom:pads');
  assert.deepEqual(host.shown(), [bdi('gis.example.com')], 'and a name of nothing but a run is no name');
});

test('data credits: the next line is a word break, and a name of 0 is no name', async () => {
  // U+0085 is a control, so the clean-up would drop it and join the words it separates
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'North\u0085Ridge\u0085Site', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('North Ridge Site')], 'read as the words it is');

  // a project file can hold anything as a name: 0 and false are no name, so the host is used
  for (const name of [0, false]) {
    const odd = makeData({ services: [custom({ name })] });
    odd.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
    await odd.A.enable('custom:pads');
    assert.deepEqual(odd.shown(), [bdi('gis.example.com')], JSON.stringify(name) + ': the host it comes from');
  }
});

test('data credits: a declaration is cut before it is escaped, so no entity is cut in half', async () => {
  // Escaping turns one character into as many as six: cutting after it would leave "&a" or "&amp" on the map, which
  // the page would read as text of the service's own making.
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '&'.repeat(70), editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  const credit = app.shown()[0];
  assert.equal(credit, bdi('&amp;'.repeat(59) + '…'), '59 whole entities and the mark that says it was cut');
  assert.equal(credit.replace(/&amp;/g, '').replace(/<\/?bdi>/g, ''), '…', 'nothing of an entity is left over: ' + credit);

  // and the whitespace left behind by a dropped character is collapsed as well: one space, not two - in the copy
  // that is kept for the service as much as on the map
  const gaps = makeData({ services: [custom()] });
  gaps.services[CUSTOM] = { name: 'Pads', copyrightText: 'City \u202e of \u0007 X', editingInfo: { dataLastEditDate: 1 } };
  await gaps.A.enable('custom:pads');
  assert.deepEqual(gaps.shown(), [bdi('City of X')], 'one space between the words');
  assert.equal(gaps.A.sets['custom:pads'].meta.copyright, 'City of X', 'and the copy kept for the service reads the same');

  // the same for a name, which is read straight from the project file and not from any copy of the app's own
  const named = makeData({ services: [custom({ name: 'North \u202e Ridge \u0007 Site' })] });
  named.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await named.A.enable('custom:pads');
  assert.deepEqual(named.shown(), [bdi('North Ridge Site')], 'one space there too');
});

test('data credits: the plain direction marks belong inside a name and stay there', async () => {
  // U+200E and U+200F are how a name says which way its neutral characters run, so they are not dropped the way the
  // marks that reorder a line are: between the words of a mixed name they stay exactly where they were written.
  const app = makeData({ services: [custom({ name: 'محطة\u200e 7 \u200fالإطلاق' })] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('محطة\u200e 7 \u200fالإطلاق')], 'the name as it is written');

  // At an end they stay as well, one of them: a mark there decides which way the words beside it are laid out, and
  // nothing around the credit can do that for it - the <bdi> only keeps the credit's own direction from reaching the
  // rest of the strip. What goes is the rest of a run at that end (see the run test below).
  const ends = makeData({ services: [custom({ name: '\u200fمحطة الإطلاق\u200e' })] });
  ends.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await ends.A.enable('custom:pads');
  assert.deepEqual(ends.shown(), [bdi('\u200fمحطة الإطلاق\u200e')], 'the name as it is written, marks and all');

  // the three layouts a mark at an end is written for, which read differently without it
  const layouts = [
    ['\u200e\u05d0\u05d1\u05d2 abc 2026', 'the mark says the Hebrew word comes first'],
    ['abc \u05d0\u05d1\u05d2!\u200f', 'the mark keeps the "!" on the Hebrew word\'s own side'],
    ['\u200fSurvey 2026 \u05d0\u05d1\u05d2', 'the mark keeps the words in the order they were written']
  ];
  for (const [text, what] of layouts) {
    const one = makeData({ services: [custom()] });
    one.services[CUSTOM] = { name: 'Pads', copyrightText: text, editingInfo: { dataLastEditDate: 1 } };
    await one.A.enable('custom:pads');
    assert.deepEqual(one.shown(), [bdi(text)], what);
    assert.equal(one.A.sets['custom:pads'].meta.copyright, text, what + ': and the copy kept for the service has it too');
  }
});

test('a service address with many /query in it is read through once', async () => {
  // `/\/query.*$/` is retried from every /query in an address that has a line break after one - which a project
  // file or an older device's settings can carry - and each try reads to the end before it fails: 30,000 of them
  // took three seconds of the page's time, every time the sets were built.
  const many = '/query'.repeat(30000);
  const url = 'https://gis.example.com/air/FeatureServer/0' + many + '\n/query';
  const app = makeData({ services: [custom({ url })] });
  const t0 = Date.now();
  app.A.buildSets();
  const took = Date.now() - t0;
  assert.ok(took < 1000, 'the sets are built without the page being held up (' + took + ' ms)');
  const def = app.A.sets['custom:pads'].def;
  assert.equal(def.url, 'https://gis.example.com/air/FeatureServer/0', 'and the address is cut at the layer, whatever follows it');

  // the same for an address that names no layer, where the last segment is what is looked for instead
  const noLayer = makeData({ services: [custom({ url: 'https://gis.example.com/air/FeatureServer' + many + '\nq' })] });
  const t1 = Date.now();
  noLayer.A.buildSets();
  const tookToo = Date.now() - t1;
  assert.ok(tookToo < 1000, 'that one too (' + tookToo + ' ms)');
  assert.equal(noLayer.A.sets['custom:pads'].def.url, 'https://gis.example.com/air/FeatureServer' + many + '\nq',
    'with no segment of it an endpoint - none is last - nothing is cut');

  // What is cut is a query endpoint: anything past a layer id whose segment begins with that word, and - where no
  // layer is named - a last segment that is the word itself. A folder or a service whose own name begins with it,
  // or is it, is a name, and the service is what follows it.
  const base = 'https://gis.example.com/rest/services';
  const shapes = [
    [base + '/air/FeatureServer/0/query', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/query?where=1%3D1&outFields=*', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/query#part', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/query/', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/Query', base + '/air/FeatureServer/0'],      // the endpoint in capitals, as the
    [base + '/air/FeatureServer/0/QUERY?f=json', base + '/air/FeatureServer/0'], // app's own comparison always read it
    [base + '/air/FeatureServer/0/', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0', base + '/air/FeatureServer/0'],
    // the other endpoints of a layer, which a person pastes from the service's own pages as readily as /query
    [base + '/air/FeatureServer/0/queryRelatedRecords', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/queryAttachments?f=json', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/0/QueryTopFeatures', base + '/air/FeatureServer/0'],
    [base + '/air/MapServer/3/queryDomains', base + '/air/MapServer/3'],
    [base + '/air/FeatureServer/0/query/relatedRecords', base + '/air/FeatureServer/0'],
    [base + '/air/FeatureServer/12/query?f=json', base + '/air/FeatureServer/12'],
    // names, every one of them: the service is at the address as written
    [base + '/Query_Results/FeatureServer/0', base + '/Query_Results/FeatureServer/0'],
    [base + '/QueryLayer/FeatureServer/0', base + '/QueryLayer/FeatureServer/0'],
    [base + '/query_points/FeatureServer/0', base + '/query_points/FeatureServer/0'],
    [base + '/Hosted/Query/FeatureServer/0', base + '/Hosted/Query/FeatureServer/0'],
    [base + '/Inquery/FeatureServer/0', base + '/Inquery/FeatureServer/0'],
    [base + '/Parks/queryable/FeatureServer/0', base + '/Parks/queryable/FeatureServer/0'],
    [base + '/QueryLayer/MapServer/3', base + '/QueryLayer/MapServer/3'],
    // a service named exactly that word, in either case: the layer under it is the address, and an endpoint of
    // that layer is still cut from it
    [base + '/Hosted/Query/MapServer/3', base + '/Hosted/Query/MapServer/3'],
    [base + '/query/FeatureServer/0', base + '/query/FeatureServer/0'],
    [base + '/query/FeatureServer/0/query', base + '/query/FeatureServer/0'],
    [base + '/query/FeatureServer/0/queryRelatedRecords', base + '/query/FeatureServer/0'],
    // and the address is read as it is written: lower-casing a capital dotted I first (U+0130 becomes two code
    // units) moved every letter after it, and the cut landed inside a word
    [base + '/\u0130\u0130/Roads/FeatureServer/0/query', base + '/\u0130\u0130/Roads/FeatureServer/0'],
    [base + '/\u0130stanbul/FeatureServer/0/Query', base + '/\u0130stanbul/FeatureServer/0']
  ];
  for (const [url2, want] of shapes) {
    const one = makeData({ services: [custom({ url: url2 })] });
    one.A.buildSets();
    assert.equal(one.A.sets['custom:pads'].def.url, want, JSON.stringify(url2));
  }
});

test('data credits: a long run of unseen characters inside a declaration is read through once', async () => {
  // A pattern anchored at the end of the text over this class is tried again from every position inside such a run,
  // and each try scans to the end before it fails: 32,000 joiners from a remote service stopped the page for
  // seconds, 128,000 for a minute and a half. Nothing here may grow faster than the text itself.
  const app = makeData({ services: [custom()] });
  // counted inside the sandbox: how much of the text the clean-up walks, character by character and code unit by
  // code unit (the first is what the cut reads, the second is the walk back over the run at the end)
  app.ctx.__read = 0; app.ctx.__units = 0;
  vm.runInContext(`(() => {
    const real = String.prototype[Symbol.iterator], code = String.prototype.charCodeAt;
    String.prototype[Symbol.iterator] = function () {
      const it = real.call(this);
      return { next: () => { globalThis.__read++; return it.next(); }, [Symbol.iterator]() { return this; } };
    };
    String.prototype.charCodeAt = function (i) { globalThis.__units++; return code.call(this, i); };
  })();`, app.ctx);

  // 32,000 is enough for the pattern this replaced to take five seconds here, and a hundredth of a millisecond for
  // the clean-up as it is now: a regression fails this in seconds rather than in minutes.
  const run = '\u200d'.repeat(32000); // the shape that froze the page: a run between two words
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'A' + run + 'B', editingInfo: { dataLastEditDate: 1 } };
  const t0 = Date.now();
  await app.A.enable('custom:pads');
  const took = Date.now() - t0;

  assert.equal(app.shown()[0], bdi('A' + '\u200d'.repeat(58) + '…'), 'the words are shown, cut as any other credit');
  assert.ok(app.ctx.__read > 0 && app.ctx.__read < 1000, 'the text is read no further than the cut needs (' + app.ctx.__read + ')');
  assert.ok(app.ctx.__units < 1000, 'and the end is walked back over its own run, not over the text (' + app.ctx.__units + ')');
  // generous: the whole of this is a fraction of a millisecond's work, and the pattern it replaces took seconds
  assert.ok(took < 2000, 'switching the layer on is not held up by it (' + took + ' ms)');
});

test('data credits: the end of a long run at the end of a declaration is walked back, not searched', async () => {
  // The run at the end is the one the clean-up itself walks: that walk must be of the run and no more.
  const app = makeData({ services: [custom()] });
  app.ctx.__units = 0;
  vm.runInContext(`(() => {
    const code = String.prototype.charCodeAt;
    String.prototype.charCodeAt = function (i) { globalThis.__units++; return code.call(this, i); };
  })();`, app.ctx);

  const n = 50000;
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'City of Example' + '\u200e'.repeat(n), editingInfo: { dataLastEditDate: 1 } };
  const t0 = Date.now();
  await app.A.enable('custom:pads');
  const took = Date.now() - t0;

  assert.deepEqual(app.shown(), [bdi('City of Example\u200e')], 'the words, with one mark kept of the run');
  assert.ok(app.ctx.__units <= 2 * n + 1000, 'the run is walked once, not once from every position in it (' + app.ctx.__units + ')');
  assert.ok(took < 2000, 'and the page is not held up (' + took + ' ms)');
});

test('data credits: a long declaration is read no further than it has to be', async () => {
  const app = makeData({ services: [custom()] });
  // the text's own reading is counted inside the sandbox: cutting it to 60 characters must not walk the whole of it
  app.ctx.__read = 0;
  vm.runInContext(`(() => {
    const real = String.prototype[Symbol.iterator];
    String.prototype[Symbol.iterator] = function () {
      const it = real.call(this);
      return { next: () => { globalThis.__read++; return it.next(); }, [Symbol.iterator]() { return this; } };
    };
  })();`, app.ctx);
  app.services[CUSTOM] = { name: 'Pads', copyrightText: 'B'.repeat(200000), editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.equal(app.shown()[0], bdi('B'.repeat(59) + '…'), 'cut to 60 characters all the same');
  assert.ok(app.ctx.__read > 0 && app.ctx.__read < 1000, 'and read a handful of characters, not 200,000 (' + app.ctx.__read + ')');
});

test('data credits: a service that declares nothing is credited by its name, and one with no name by its host', async () => {
  const app = makeData({ services: [custom()] });
  app.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await app.A.enable('custom:pads');
  assert.deepEqual(app.shown(), [bdi('Launch pads')], 'the user\'s own name for it');

  // a name is the user's words and goes on the map escaped too
  const rude = makeData({ services: [custom({ name: '<b>Pads</b>' })] });
  rude.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await rude.A.enable('custom:pads');
  assert.deepEqual(rude.shown(), [bdi('&lt;b&gt;Pads&lt;/b&gt;')]);

  // a project file can carry a service with no name: a layer that is on is credited with where it came from
  const unnamed = makeData({ services: [custom({ name: '' })] });
  unnamed.services[CUSTOM] = { name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } };
  await unnamed.A.enable('custom:pads');
  assert.deepEqual(unnamed.shown(), [bdi('gis.example.com')], 'the host of the service');

  // and one whose URL is no URL either is credited with nothing rather than with an empty credit
  const nowhere = makeData({ services: [custom({ name: '', url: 'not a url' })] });
  await nowhere.A.enable('custom:pads');
  assert.deepEqual(nowhere.shown(), [], 'nothing to credit, and nothing put up');
  assert.deepEqual(nowhere.negative(), []);
});

test('data credits: the declared text replaces the name instead of being added to it', async () => {
  const app = makeData({ services: [custom()] });
  let answer = null;
  app.services[CUSTOM] = () => new Promise(res => { answer = res; });
  const on = app.A.enable('custom:pads');
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(app.shown(), [bdi('Launch pads')], 'the name is up at once, while the metadata is still on its way');
  answer({ name: 'Pads', copyrightText: 'City of Example', editingInfo: { dataLastEditDate: 1 } });
  await on;
  assert.deepEqual(app.shown(), [bdi('City of Example')], 'the declared text takes the name\'s place');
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
  assert.deepEqual(app.shown(), [bdi('Launch pads')]);

  // renamed in its settings (what 'providers' leads to)
  app.MB.settings.dataServices[0].name = 'Pads of my own';
  app.A.buildSets();
  assert.deepEqual(app.shown(), [bdi('Pads of my own')], 'the credit follows the name');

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

  // What is stored is cleaned before it is cut to 300 characters, so those are 300 characters of the credit itself
  // and not of characters that are dropped on the way to the map.
  const noise = makeData({ services: [custom()] });
  noise.services[CUSTOM] = { name: 'Pads', copyrightText: '\u202e\u0007'.repeat(100) + 'B'.repeat(400), editingInfo: { dataLastEditDate: 1 } };
  await noise.A.enable('custom:pads');
  assert.equal(noise.A.sets['custom:pads'].meta.copyright, 'B'.repeat(299) + '…', 'the words alone, then cut');
  assert.deepEqual(noise.shown(), [bdi('B'.repeat(59) + '…')], 'and the map shows the same text, cut shorter');

  // metadata stored by an earlier version has no copyright at all: the service is read once more for it
  const old = makeData({ services: [custom()] });
  await old.A.db.set('meta', 'custom:pads', { lastEdit: 1700000000000, checkedAt: Date.now(), serviceName: 'Pads' });
  old.services[CUSTOM] = { name: 'Pads', copyrightText: 'City of Example', editingInfo: { dataLastEditDate: 1700000000000 } };
  await old.A.enable('custom:pads');
  assert.ok(old.fetched.includes(CUSTOM), 'the service was asked again');
  assert.deepEqual(old.shown(), [bdi('City of Example')]);

  // and once it is known, a layer switched on again inside the check interval asks nothing
  old.A.disable('custom:pads');
  old.fetched.length = 0;
  await old.A.enable('custom:pads');
  assert.deepEqual(old.fetched, [], 'nothing was asked for a second time');
  assert.deepEqual(old.shown(), [bdi('City of Example')], 'the credit comes from what is already known');

  // The common case is a service that declares nothing: one that answered with an empty text, and one that has no
  // copyrightText at all, are both done with - neither is read again on every check for the sake of a credit.
  const answers = [{ name: 'Pads', copyrightText: '', editingInfo: { dataLastEditDate: 1 } }, { name: 'Pads', editingInfo: { dataLastEditDate: 1 } }];
  for (const says of answers) {
    const quiet = makeData({ services: [custom()] });
    quiet.services[CUSTOM] = says;
    await quiet.A.enable('custom:pads');
    assert.deepEqual(quiet.fetched, [CUSTOM], 'asked once: ' + JSON.stringify(says));
    assert.equal(quiet.A.sets['custom:pads'].meta.copyright, '', 'and what it declares is known to be nothing');
    quiet.A.disable('custom:pads');
    quiet.fetched.length = 0;
    await quiet.A.enable('custom:pads');
    assert.deepEqual(quiet.fetched, [], 'and not asked again while the check interval holds: ' + JSON.stringify(says));
    assert.deepEqual(quiet.shown(), [bdi('Launch pads')], 'credited by its name');
  }
});


/* ---------------------------------------------------------------- the two chart band symbols
 * Class E airspace with a floor above the surface is charted as a vignette (a band fading inward from the outline)
 * and special use airspace as a comb (ticks along the inside of it). The engine has no style for either, so each is
 * drawn as lines of its own along the area's outline, offset inward by half their width so the whole of the symbol
 * lies inside the area and two areas that touch never run into each other. What is checked here is what those lines
 * are and which way inward is; how they look beside the drawing they replace is a picture (out/screens/bands-*.png).
 */

const ll = (lat, lng) => ({ lat, lng });
// A square, counterclockwise with north up: south-west, south-east, north-east, north-west.
const CCW = [ll(39.9, -100), ll(39.9, -99.9), ll(40, -99.9), ll(40, -100)];
const CW = CCW.slice().reverse();
const closed = r => r.concat([r[0]]);
const area = (band, extra) => ({
  options: Object.assign({ band, color: '#b23a7e', opacity: .9 }, extra || {}),
  getLatLngs: () => [CCW]
});

/* Which way a band lies is not asked by repeating the rule the code uses - that is how a wrong rule passes. It is
 * asked of the drawing: take the middle of an edge, step half a band's width to the side the offset would put the
 * band on, and ask whether that point is inside the area the ring bounds. The answer comes from a ray cast written
 * out here, with none of the app's code in it.
 *
 * Where a positive offset goes: the engine offsets to the right of the way a line is drawn on screen, and the
 * screen has x east and y south. An edge running (dLng, dLat) is drawn running (dLng, -dLat), and the right of
 * that, in screen terms, is (dLat, dLng) - which back on the ground is (dLat, -dLng). */
const rightOf = (a, b) => { const dx = b.lng - a.lng, dy = b.lat - a.lat, n = Math.hypot(dx, dy) || 1; return { lng: dy / n, lat: -dx / n }; };
// Is the place inside the ring? A ray cast, by the even-odd rule.
function inRing(ring, p) {
  let into = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < (b.lng - a.lng) * (p.lat - a.lat) / (b.lat - a.lat) + a.lng) into = !into;
  }
  return into;
}
// A step of about a third of the shortest side, so it lands well inside a band's width and well inside the area.
const STEP = 0.0008;

function bandFallsInside(A, rings, holeOf) {
  const out = [];
  for (const { ring, hole, area } of rings) {
    const sign = A.bands.inward(ring, hole);
    const a = ring[0], b = ring[1], side = rightOf(a, b);
    const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
    const at = { lat: mid.lat + sign * STEP * side.lat, lng: mid.lng + sign * STEP * side.lng };
    // inside the shape: inside its outline, and - where there is one - not inside the hole
    const inside = inRing(area.outline, at) && !(area.hole && inRing(area.hole, at));
    out.push(inside);
  }
  return out;
}

test('a band is laid on the side of a ring the area really is, whichever way the ring runs', () => {
  const { A } = makeData();
  const square = (s, w, n, e) => [ll(s, w), ll(s, e), ll(n, e), ll(n, w)];   // counterclockwise over the ground
  const outline = square(39.9, -100.1, 40.1, -99.9);
  const hole = square(39.95, -100.05, 40.05, -99.95);
  const area = { outline, hole };

  for (const [name, ring, isHole] of [
    ['an outline counterclockwise over the ground', outline, false],
    ['the same outline clockwise', outline.slice().reverse(), false],
    ['a hole counterclockwise', hole, true],
    ['the same hole clockwise', hole.slice().reverse(), true]
  ]) {
    const [inside] = bandFallsInside(A, [{ ring: closed(ring), hole: isHole, area }], null);
    assert.equal(inside, true, name + ': the band falls inside the area, not outside it');
  }
});

test('a ring drawn across the date line is the ring it is, and its band falls inside it too', () => {
  const { A } = makeData();
  // a square straddling 180, counterclockwise over the ground, written the way a service hands one over
  const ring = [ll(-0.01, 179.99), ll(-0.01, -179.99), ll(0.01, -179.99), ll(0.01, 179.99)];
  // the same square with every longitude counted on past 180, so a ray cast can read it
  const flat = ring.map(p => ll(p.lat, p.lng < 0 ? p.lng + 360 : p.lng));
  const sign = A.bands.inward(closed(ring), false);
  const a = flat[0], b = flat[1], side = rightOf(a, b);
  const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
  const at = { lat: mid.lat + sign * 0.004 * side.lat, lng: mid.lng + sign * 0.004 * side.lng };
  assert.equal(inRing(flat, at), true, 'the band is inside the square, not north of it');
  assert.equal(A.bands.inward(closed(ring.slice().reverse()), false), -sign, 'and the other way round for the other winding');
});

test('a chart band is lines inside the area\'s outline, in its color, and never in the way of a pointer', () => {
  const { A } = makeData();
  const lines = A.bands.of(area('vignette'));
  assert.equal(lines.length, 3, 'the outline three widths over each other: darkest at the outline');
  assert.deepEqual(Array.from(lines, l => l.options.weight), [13, 8, 3.5]);
  assert.deepEqual(Array.from(lines, l => l.options.opacity), [.1, .13, .17]);
  assert.deepEqual(Array.from(lines, l => Math.abs(l.options.lineOffset)), [6.5, 4, 1.75],
    'each offset by half its own width, so the whole of it is on one side of the outline');
  assert.equal(new Set(Array.from(lines, l => Math.sign(l.options.lineOffset))).size, 1, 'and all three the same side');
  for (const l of lines) {
    assert.equal(l.options.color, '#b23a7e', 'the area\'s own color');
    assert.equal(l.options.fill, false, 'a band fills nothing');
    assert.equal(l.options.interactive, false, 'and a click goes through it to the area under it');
    assert.equal(l.options.pane, 'mb-data');
    assert.equal(l.latlngs.length, 1, 'one line per ring: which way is inward is the ring\'s own answer');
    // closed, and begun and ended halfway along the first side rather than at a corner
    assert.equal(l.latlngs[0].length, CCW.length + 2);
    assert.deepEqual(l.latlngs[0][0], l.latlngs[0][l.latlngs[0].length - 1], 'it ends where it started');
    assert.deepEqual(l.latlngs[0][0], { lat: (CCW[0].lat + CCW[1].lat) / 2, lng: (CCW[0].lng + CCW[1].lng) / 2 });
  }

  const comb = A.bands.of(area('comb'));
  assert.equal(comb.length, 1, 'a comb is one dashed line: each dash is a tick reaching in from the outline');
  assert.equal(comb[0].options.weight, 7, 'as long as a tick, which is as long as it was drawn before');
  assert.equal(Math.abs(comb[0].options.lineOffset), 3.5, 'offset by half of that, so all of it is on one side');
  assert.equal(comb[0].options.dashArray, '1.5,6.5', 'as wide as a tick, one every 8 px');
  assert.equal(comb[0].options.lineCap, 'butt', 'and square-ended, as a tick is');
  assert.equal(comb[0].options.interactive, false);

  assert.equal(A.bands.of(area(null)), null, 'an area whose style asks for no band gets none');
  assert.equal(A.bands.of({ options: { band: 'vignette' } }), null, 'and nothing is made for an object with no outline');
});

test('every ring of an area carries the band, each offset into the area and not out of it', () => {
  const { A } = makeData();
  // a square hole, clockwise over the ground: the other way round from the outline that holds it
  const hole = [ll(39.93, -99.98), ll(39.96, -99.98), ll(39.96, -99.95), ll(39.93, -99.95)];
  const multi = { options: { band: 'comb', color: '#2c6bd1' }, getLatLngs: () => [[CCW, hole], [CW]] };
  const lines = A.bands.of(multi);
  assert.equal(lines.length, 3, 'the outline, its hole, and the second part');
  assert.deepEqual(Array.from(lines, l => l.latlngs[0].length), [6, 6, 6], 'each closed, and begun off its corner');
  const offsets = Array.from(lines, l => Math.sign(l.options.lineOffset));
  assert.equal(offsets[0], offsets[1], 'the outline and its hole lie on the same ground: the area between them');
  assert.equal(offsets[2], -offsets[0], 'the second part runs the other way, so its own inside is the other side');
  // a ring of fewer than three points is no ring and draws nothing
  assert.equal(A.bands.of({ options: { band: 'comb' }, getLatLngs: () => [[ll(1, 2), ll(3, 4)]] }), null);
});

test('a layer loads from the zoom that is shown, whatever a hill in the middle of a 3D map makes of the map\'s own', async () => {
  const { A, MB, refresh } = makeData(), asked = [];
  await A.enable('fria');
  const ds = A.sets.fria, from = A.minZoomOf(ds.def);
  ds.checking = false;
  A.loadCell = (s, cell) => asked.push(cell.key);
  MB.map.getZoom = () => from - 0.004;
  MB.chosenZoom = () => from;
  refresh.call(A);
  assert.ok(asked.length > 0);
  assert.doesNotMatch(ds.status, /Zoom in/);
  MB.chosenZoom = () => from - 0.25;
  refresh.call(A);
  assert.match(ds.status, /Zoom in to zoom/);
});

test('whatever goes by the zoom goes by the one that is shown', () => {
  for (const f of ['adsb', 'ais', 'datalayers', 'declination', 'importstyle', 'mavlink', 'offline', 'places', 'search', 'tiles']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'), /map\.getZoom\(\)/, f);
  }
});
