'use strict';
// The parity suite's own rules (no browser needed). The end-to-end specs under tests/e2e/ are what proves the app
// still behaves after the map library is replaced, so not one of them may name that library or reach into it: they
// ask the app and its test hooks (js/testhooks.js) instead. A spec that reaches for a library class, selector,
// object or accessor would have to be rewritten with the engine, and would then prove nothing about the move.
//
// A lint like this can never be complete; the aim is that the plausible ways to reach the library are caught and
// plausible app-level code is not. Where the two pull against each other it lets the line through, and the second
// test below holds both halves of that bargain to examples.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const E2E = path.join(ROOT, 'tests', 'e2e');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p)); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// The libraries' names. A line that asks the engine what it is called may say one (a spec can skip a scenario that
// only applies to one engine), so these are checked apart from the rest.
const NAMES = [
  [/leaflet/i, 'the map library by name'],
  [/geoman/i, 'the drawing library by name'],
  [/maplibre/i, 'the next map library by name']
];
const ASKS_THE_ENGINE = /MB\s*\.\s*test\s*\.\s*engine\b/;

// The library's own members. Each rule is written to catch the ways a name can be reached (a.b, a['b'], a taken out
// of MB) without rejecting the app's own names that read alike: .marker-icon-btn is the Icon button, `rpm: 90` is an
// engine speed, `attrs._id` is an imported field, a local `L` is a length, and an svg inside one of the app's own
// mb-* elements is the app's own drawing.
const DATA_KEYS = 'id|ids|args|key|keys|name|type|count';
const FACTORIES = 'marker|latLng|latLngBounds|point|bounds|polyline|polygon|circle|circleMarker|rectangle|tileLayer|divIcon|icon|imageOverlay|featureGroup|layerGroup|map|control|svg|canvas|extend|setOptions|stamp';
const ACCESSORS = 'getLatLngs?|setLatLngs?|getRadius|setRadius|getBounds|getLayers|getElement|setStyle|addTo|bindTooltip|getTooltip|openPopup|latLngToContainerPoint|containerPointToLatLng|eachLayer|hasLayer|getTileUrl|divIcon|tileLayer|enableLayerDrag|distanceTo|project|unproject|getPane|createPane';
// What holds a layer of the library's: the selection, or a variable named after one. (`options` is only the
// library's on one of these - a <select> element and the app's own objects have options of their own.)
const LAYERS = '(MB\\s*\\.\\s*(selected|multi)|\\b(layer|feature|shape|f|l)\\b)';
// Elements only the map library draws. `svg` is not among them: the app's own buttons and icons are svg too, so it
// counts only right after #map (the rule below), where the drawing is the library's.
const ELEMENTS = 'path|canvas|image|g';
const IN_MAP = 'path|svg|canvas|image|g';
const RULES = [
  // the library global: its classes and namespaces are capitalized, its factories are the few names above
  [new RegExp(`(^|[^\\w$.])L\\s*\\.\\s*([A-Z]|(${FACTORIES})\\b)`), 'the library global (L.x)'],
  [/(^|[^\w$.])L\s*\[\s*['"]/, 'the library global, by name (L["x"])'],
  // the map and the layer objects it draws with, however they are reached
  [/MB\s*\.\s*(map|featureLayers|groups|baseLayer)\b/, 'the map or its layers (MB.map, MB.featureLayers, MB.groups, MB.baseLayer)'],
  [/MB\s*\[\s*['"](map|featureLayers|groups|baseLayer)['"]/, 'the map or its layers, by name'],
  [/\{[^{}]*\b(map|featureLayers|groups|baseLayer)\b[^{}]*\}\s*=\s*MB\b/, 'the map or its layers, taken out of MB'],
  // a private member (the app's own data keys are not one)
  [new RegExp(`[\\w$)\\]]\\s*\\.\\s*_(?!(${DATA_KEYS})\\b)[A-Za-z_$]`), 'a private member (._x)'],
  [new RegExp(`\\[\\s*['"]_(?!(${DATA_KEYS})\\b)[A-Za-z_$]`), 'a private member, by name (["_x"])'],
  // the drawing plugin
  [/\.\s*pm\b/, 'the drawing plugin on a layer (.pm)'],
  [/\[\s*['"]pm['"]/, 'the drawing plugin, by name (["pm"])'],
  [/(^|[^\w$])pm-[a-z]/i, 'a pm-* class'],
  [/(^|[^\w$])pm:[a-z]/i, 'a pm: event'],
  // asking a layer object for anything at all, whichever way it was reached (MB.selected, a multi-selection, a restore)
  [new RegExp(`\\.\\s*(${ACCESSORS})\\s*\\(`), 'a library accessor'],
  [new RegExp(`${LAYERS}\\s*(\\[[^\\]]*\\])?\\s*\\.\\s*options\\b`), 'a layer\'s library options'],
  // what the library draws inside the map
  [new RegExp(`#map\\s*[>+~]?\\s*(${IN_MAP})\\b`), 'an element the library draws inside the map'],
  [new RegExp(`(querySelector(All)?|locator|\\$\\$?)\\(\\s*['"](${ELEMENTS})['"]`), 'an element of the library\'s own drawing'],
  [new RegExp(`['"](${ELEMENTS})\\s*[.#[:]`), 'a selector on an element of the library\'s own drawing'],
  [/cursor-marker/, 'the draw cursor\'s own class'],
  [/\[[^\]]*=\s*['"][^'"\]]*(leaflet|geoman|maplibre|pm-)/i, 'an attribute selector naming the library']
];

// The first rule a line breaks, or null.
function breaks(line) {
  if (!ASKS_THE_ENGINE.test(line)) { for (const [re, what] of NAMES) if (re.test(line)) return what; }
  for (const [re, what] of RULES) if (re.test(line)) return what;
  return null;
}

test('no end-to-end spec names the map library: only ids, data-* attributes, the app\'s own classes and MB.test', () => {
  const files = filesUnder(E2E);
  assert.ok(files.length >= 5, 'the specs were found');
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const what = breaks(line);
      assert.ok(!what, `${rel}:${i + 1} names ${what}; ask the app or MB.test instead\n  ${line.trim()}`);
    });
  }
});

test('the rules above catch what they are for, and leave the app\'s own names alone', () => {
  const rejected = [
    // the library's own classes and selectors
    "page.locator('#map path')",
    "page.locator('#map svg')",
    "page.locator('#map canvas')",
    "page.locator('#map > svg')",
    "page.locator('#map').locator('path')",
    "page.locator('path.mb-selected')",
    "document.querySelectorAll('path')",
    'page.locator(\'[class*="leaflet"]\')',
    "page.locator('.leaflet-control-zoom-in')",
    "page.locator('.leaflet-marker-icon')",
    "page.locator('.pm-textarea')",
    "page.locator('#map .cursor-marker')",
    "page.locator('[data-x=\"pm-text\"]')",
    // the map and its layers, however they are reached
    'MB.map.setView([40, -100], 14)',
    'MB.map.eachLayer(fn)',
    'MB.map.getZoom()',
    "MB.map['_zoom']",
    'const { map } = MB;',
    'MB.featureLayers[id]._path',
    'MB.featureLayers[id].getLatLng()',
    'MB.groups[id].getLayers()',
    'MB.baseLayer.getTileUrl({ x, y, z })',
    'MB.selected.getBounds()',
    '[...MB.multi][0].getBounds()',
    'MB.restoreFeature(d).getBounds()',
    'MB.selected.options.color',
    'layer.getLatLngs()',
    'const r = layer.getRadius();',
    // the library global and the drawing plugin
    "L['marker'](latlng)",
    'new L.Marker(latlng)',
    'L.circle(ll, { radius: 5 })',
    "layer['pm'].enable()",
    'layer.pm.focus()',
    "map.on('pm:create', fn)"
  ];
  const allowed = [
    // the app's own markup and classes
    "page.locator('#propsBody .marker-icon-btn')",
    "page.locator('#map textarea[data-mb-text]')",
    "page.locator('#map .mb-ac svg')",
    "page.locator('#toolbar svg.shape-icon')",
    "document.querySelector('#radiusUnit').options.length",
    'const n = dialog.options.length;',
    "page.locator('[data-mb-act=\"zoom-in\"]')",
    "page.locator('[data-mb=\"credits\"]')",
    "page.locator('.mb-snap-tip')",
    "page.locator('#mapwrap')",
    '// the #map element is not a canvas of the app\'s own',
    // the hooks and the app's own API
    'MB.test.setView(40, -100, 14)',
    'MB.test.view().zoom',
    'MB.test.ring(id)',
    'MB.test.onMap(id)',
    'MB.test.shownAngle(id)',
    'MB.serializeProject().features',
    'MB.selected.mb.type',
    'MB.rectRing(MB.test.ring(id))',
    "test.skip(await page.evaluate(() => MB.test.engine) !== 'leaflet');",
    // names that only read like the library's
    '{ rpm: 90, alt: 100 }',
    "const when = '3:15 pm: sunset';",
    '// shown at 5pm: nothing else',
    'const L = points.length;',
    'expect(L.toFixed(1)).toBe(\'12.0\');',
    'const id = f.attributes._id;',
    'const wrap = (..._args) => 0;',
    'const url = URL.createObjectURL(blob);'
  ];
  for (const line of rejected) assert.ok(breaks(line), 'should be rejected: ' + line);
  for (const line of allowed) assert.equal(breaks(line), null, 'should be allowed: ' + line);
});

/* ---------------------------------------------------------------- the fixture projects
 * tests/fixtures/projects holds a hand-written project per area and, beside it, the file the app saves after
 * opening it. The browser suite (tests/e2e/fixtures.spec.js) proves those files still open and save back as
 * themselves; what is checked here needs no browser: that they are still the files that were generated, and that
 * between them they use every style the app offers - a fixture that misses one proves nothing about it. */

const fixtures = require('./fixtures/projects');
const UPDATE = !!process.env.GENGIS_UPDATE_FIXTURES;

// The build the fixture files were generated with. They are frozen on purpose: they are what a user's saved
// project looks like, and the app must go on reading them. Regenerating them (GENGIS_UPDATE_FIXTURES=1) is a
// deliberate act, and this line is changed with it, so a quiet change to the saved format cannot pass.
const FROZEN_AT = '0.21.3';

test('every fixture project is the file that was generated, frozen at the build that saved it', () => {
  for (const name of fixtures.all()) {
    const p = fixtures.saved(name);
    assert.equal(p.format, 'gengis-project', name + ' is a project file');
    assert.equal(p.schema, 2, name + ' is of the current schema');
    assert.equal(p.generator && p.generator.version, FROZEN_AT,
      `${name} was saved by GenGIS ${p.generator && p.generator.version}, and the fixtures are frozen at ${FROZEN_AT}. ` +
      'Regenerate them all with GENGIS_UPDATE_FIXTURES=1 and change FROZEN_AT, or leave the files alone.');
    assert.ok(Array.isArray(p.features), name + ' holds its objects');
    assert.ok(Array.isArray(p.layers) && p.layers.length, name + ' holds its layers');
  }
});

// The app's own style catalogs, read out of the modules that declare them (no browser: a stub of the map library
// is enough to load them, as tests/text.test.js does).
function styleCatalogs() {
  const ctx = {
    window: {}, console: { warn() {}, log() {}, error() {} }, Math, Date,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    document: { createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {} }), getElementById: () => null },
    L: {
      marker: () => ({}), featureGroup: () => ({ options: {} }), latLng: (a, b) => ({ lat: a, lng: b }),
      latLngBounds: () => ({ isValid: () => false }), divIcon: o => ({ options: o }), point: (x, y) => ({ x, y }),
      polyline: () => ({}), polygon: () => ({}), rectangle: () => ({}), circle: () => ({}),
      Path: class Path {}, Marker: class Marker {}, Util: { falseFn: () => false },
      ImageOverlay: Object.assign(function () {}, { extend: () => class {}, prototype: { _reset() {}, _animateZoom() {} } }),
      DomUtil: { addClass() {}, removeClass() {} }, DomEvent: { stop() {}, on() {}, off() {} }
    }
  };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/features.js', 'js/fillpatterns.js']) vm.runInContext(read(f), ctx, { filename: f });
  return ctx.window.MB;
}

test('the fixture projects use every object type, line style, fill pattern, marker shape and font the app has', () => {
  const MB = styleCatalogs();
  const used = { type: new Set(), dash: new Set(), fillPattern: new Set(), markerShape: new Set(), textFont: new Set() };
  for (const name of fixtures.all()) {
    for (const f of fixtures.saved(name).features) {
      const st = f.style || {};
      used.type.add(f.type);
      if (st.dash) used.dash.add(st.dash);
      if (st.fillPattern) used.fillPattern.add(st.fillPattern);
      if (f.type === 'marker') used.markerShape.add(MB.markerShape(st)); // (no shape named: a pin, as the app reads it)
      if (f.type === 'text') used.textFont.add(st.textFont || 'default');
    }
  }
  const catalogs = { type: MB.typeLabels, dash: MB.dashStyles, fillPattern: MB.fillPatterns, markerShape: MB.markerShapes, textFont: MB.textFonts };
  for (const what of Object.keys(catalogs)) {
    const missing = Object.keys(catalogs[what]).filter(k => !used[what].has(k));
    assert.deepEqual(missing, [], `no fixture project uses ${what}: ${missing.join(', ')} - add one, or the migration has nothing to compare for it`);
    const unknown = Array.from(used[what]).filter(k => !catalogs[what][k]);
    assert.deepEqual(unknown, [], `the fixtures use a ${what} the app does not offer: ${unknown.join(', ')}`);
  }
});

/* ---------------------------------------------------------------- what the app hands the map library
 * Every base map is built by js/store.js from a template, a set of options and (for WMS) request parameters. What
 * it hands the library for each one is pinned in tests/fixtures/tiles/templates.json through a fake library that
 * records instead of drawing, so the whole of buildBaseLayer is covered without a browser. Turning a template into
 * one tile's address is the library's own work, and is pinned in the browser (tests/e2e/tiles.spec.js). */

const TILES_DIR = path.join(ROOT, 'tests', 'fixtures', 'tiles');
const tilesJson = f => JSON.parse(fs.readFileSync(path.join(TILES_DIR, f), 'utf8'));
const PROVIDERS = tilesJson('providers.json').providers;

// Leaflet 1.9.4's own option names: the options of Layer, GridLayer, TileLayer and TileLayer.WMS together
// (vendor/leaflet/leaflet.js). js/mapsources.js reads them off the class to tell a WMS request parameter from an
// option of the layer, which an imported file or a project must never be able to set.
const WMS_OPTIONS = {
  pane: 'overlayPane', attribution: null, bubblingMouseEvents: true,
  tileSize: 256, opacity: 1, updateWhenIdle: false, updateWhenZooming: true, updateInterval: 200, zIndex: 1,
  bounds: null, minZoom: 0, maxZoom: 18, maxNativeZoom: undefined, minNativeZoom: undefined, noWrap: false,
  className: '', keepBuffer: 2, subdomains: 'abc', errorTileUrl: '', zoomOffset: 0, tms: false,
  zoomReverse: false, detectRetina: false, crossOrigin: false, referrerPolicy: false, crs: null, uppercase: false
};

// A map library that records what it is asked to make. The tile layers it hands back answer only what js/store.js
// does to them (setParams on a WMS layer).
function recordingLibrary() {
  const layer = (kind, url, options) => ({ kind, url, options, params: null, setParams(p) { this.params = Object.assign({}, this.params || {}, p); return this; } });
  const tileLayer = (url, options) => layer('xyz', url, options);
  tileLayer.wms = (url, options) => layer('wms', url, options);
  // The app's own tile layer classes (js/mapsources.js): quadkey addresses, and layers blended per tile.
  function extend(proto) {
    const kind = proto.createTile ? 'blended' : 'quadkey';
    function Made(a, b, c) {
      this.kind = kind;
      if (kind === 'blended') { this.sublayers = a; this.alphas = b; this.options = c; this.url = a[0].url; }
      else { this.url = a; this.options = b; }
    }
    Made.prototype = Object.assign({}, proto);
    return Made;
  }
  const L = {
    tileLayer,
    latLngBounds: raw => ({ isValid: () => true, __bounds: raw }),
    CRS: { EPSG4326: '<the library\'s EPSG:4326>' },
    Browser: { retina: false },
    Util: { template: (s, data) => s.replace(/\{ *([\w_ -]+) *\}/g, (m, k) => data[k]) },
    TileLayer: Object.assign(function () {}, { prototype: { initialize() {} }, extend, WMS: { prototype: { options: WMS_OPTIONS } } })
  };
  return L;
}

// js/store.js and js/mapsources.js with that library under them, and the fixture providers as the device's own.
function storeWithRecordingLibrary() {
  const L = recordingLibrary();
  const ctx = {
    window: {}, L, console: { warn() {}, log() {}, error() {} }, Math, Date,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), getElementById: () => null, body: { appendChild() {} } }
  };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/mapsources.js']) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB;
  MB.settings = { providers: PROVIDERS, keys: {}, dataServices: [], search: {} };
  MB.getProvider = id => PROVIDERS.find(p => p.id === id);
  return MB;
}

// What was handed over, as it goes into the fixture: no functions, and the library's bounds object as the corners
// it was made from.
function handedOver(l) {
  assert.ok(l, 'a base map was built');
  const options = {};
  Object.keys(l.options).sort().forEach(k => {
    const v = l.options[k];
    if (typeof v === 'function') return;
    options[k] = (v && typeof v === 'object' && '__bounds' in v) ? v.__bounds : v;
  });
  const out = { kind: l.kind, url: l.url, options };
  if (l.params) out.params = l.params;
  if (l.sublayers) { out.sublayers = l.sublayers; out.alphas = l.alphas; }
  return JSON.parse(JSON.stringify(out));
}

test('every base map hands the map library the same address template, options and parameters as always', () => {
  const MB = storeWithRecordingLibrary();
  const build = key => handedOver(MB.buildBaseLayer(key));
  const got = { builtin: {}, cartoOptions: {}, custom: {} };

  // the built-in base maps, with no key entered and the label option left alone
  for (const key of Object.keys(MB.basemaps)) got.builtin[key] = build(key);

  // CARTO: each choice of its label option, and once with a key that has to be encoded
  const carto = Object.keys(MB.basemaps).filter(k => MB.basemaps[k].keyGroup === 'carto');
  const labels = MB.builtinKeyGroups.carto.options[0].choices.map(c => c[0]);
  for (const key of carto) {
    for (const opt of labels) { MB.settings.keys = { cartoLabels: opt }; got.cartoOptions[key + ' | ' + opt] = build(key); }
    MB.settings.keys = { carto: 'a b&c', cartoLabels: 'all' };
    got.cartoOptions[key + ' | all | with a key'] = build(key);
  }
  MB.settings.keys = {};

  // and one custom provider per way an address can be built
  for (const p of PROVIDERS) got.custom[p.id] = build('custom:' + p.id);

  if (UPDATE) {
    fs.writeFileSync(path.join(TILES_DIR, 'templates.json'), JSON.stringify(got, null, 2) + '\n');
    return;
  }
  assert.deepEqual(got, tilesJson('templates.json'));
});

test('a provider cannot set an option of the map library through its WMS parameters', () => {
  const MB = storeWithRecordingLibrary();
  // the names Leaflet itself would take as options, and the ones WMS sends of its own: none of them may come from
  // a file (an "attribution" among them would put a project's own HTML into the credits)
  assert.equal(MB.mapSources.safeWmsParams({ attribution: '<img onerror=alert(1)>' }), null);
  assert.equal(MB.mapSources.safeWmsParams({ tileSize: '4096', crs: 'EPSG:1', BBOX: '0,0,1,1', request: 'GetCapabilities' }), null);
  // (the modules run in a sandbox of their own, so what they make is compared by its contents)
  assert.deepEqual(Object.assign({}, MB.mapSources.safeWmsParams({ time: '2024-01-01', attribution: 'no', 'bad name!': 'no' })), { time: '2024-01-01' });
});
