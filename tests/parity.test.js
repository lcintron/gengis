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

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const E2E = path.join(ROOT, 'tests', 'e2e');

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
