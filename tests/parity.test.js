'use strict';
// The parity suite's own rules (no browser needed). The end-to-end specs under tests/e2e/ are what proves the app
// still behaves after the map library is replaced, so not one of them may name that library or reach into it: they
// ask the app and its test hooks (js/testhooks.js) instead. A spec that reaches for a library class, selector,
// object or accessor would have to be rewritten with the engine, and would then prove nothing about the move.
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

// What goes with the map library, and must therefore not appear in a spec. Each rule is written to catch the ways a
// name can be reached (a.b, a['b']) without rejecting the app's own names that merely read alike (.marker-icon-btn
// is the Icon button, `rpm: 90` is an engine speed, a local `L` is a length).
const FORBIDDEN = [
  [/leaflet/i, 'the map library by name'],
  [/geoman/i, 'the drawing library by name'],
  [/maplibre/i, 'the next map library by name'],
  [/(^|[^\w$.])L\s*(\.\s*[A-Za-z_$]|\[\s*['"])/, 'the library global (L.x, L["x"])'],
  [/MB\s*\.\s*(map|featureLayers|baseLayer)\b/, 'the map or its layers (MB.map, MB.featureLayers, MB.baseLayer)'],
  [/MB\s*\[\s*['"](map|featureLayers|baseLayer)['"]/, 'the map or its layers, by name'],
  [/\.\s*_[A-Za-z_$]/, 'a private member (._x)'],
  [/\[\s*['"]_[A-Za-z_$]/, 'a private member, by name (["_x"])'],
  [/\.\s*pm\b/, 'the drawing plugin on a layer (.pm)'],
  [/\[\s*['"]pm['"]/, 'the drawing plugin, by name (["pm"])'],
  [/(^|[^\w$])pm-[a-z]/i, 'a pm-* class'],
  [/(^|[^\w$])pm\s*:\s*[a-z]/i, 'a pm: event'],
  [/\b(getLatLngs?|setLatLngs?|getRadius|setRadius|latLngToContainerPoint|containerPointToLatLng|eachLayer|hasLayer|getTileUrl|divIcon|tileLayer|enableLayerDrag|getElement)\s*\(/, 'a library accessor'],
  [/cursor-marker/, 'the draw cursor\'s own class'],
  [/#map[^'"`]*[\s>]+(path|svg|canvas|image|g)\b/, 'an element the library draws inside the map'],
  [/\[[^\]]*=\s*['"][^'"\]]*(leaflet|geoman|maplibre|pm-)/i, 'an attribute selector naming the library']
];

// The first rule a line breaks, or null.
function breaks(line) {
  for (const [re, what] of FORBIDDEN) if (re.test(line)) return what;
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
    "page.locator('#map path')",
    "page.locator('#map svg')",
    "page.locator('#map canvas')",
    "page.locator('#map > svg')",
    'page.locator(\'[class*="leaflet"]\')',
    "page.locator('.leaflet-control-zoom-in')",
    "page.locator('.leaflet-marker-icon')",
    "page.locator('.pm-textarea')",
    'layer.getLatLngs()',
    'const r = layer.getRadius();',
    'MB.map.setView([40, -100], 14)',
    'MB.map.eachLayer(fn)',
    'MB.map.getZoom()',
    "MB.featureLayers[id]._path",
    "MB.featureLayers[id].getLatLng()",
    "MB.baseLayer.getTileUrl({ x, y, z })",
    "L['marker'](latlng)",
    'new L.Marker(latlng)',
    "MB.map['_zoom']",
    "layer['pm'].enable()",
    'layer.pm.focus()',
    "map.on('pm:create', fn)",
    "page.locator('#map .cursor-marker')",
    "page.locator('[data-x=\"pm-text\"]')"
  ];
  const allowed = [
    "page.locator('#propsBody .marker-icon-btn')",
    "page.locator('#map textarea[data-mb-text]')",
    "page.locator('[data-mb-act=\"zoom-in\"]')",
    "page.locator('[data-mb=\"credits\"]')",
    "page.locator('.mb-snap-tip')",
    "page.locator('#mapwrap')",
    'MB.test.setView(40, -100, 14)',
    'MB.test.view().zoom',
    'MB.test.ring(id)',
    'MB.test.onMap(id)',
    'MB.serializeProject().features',
    'MB.selected.mb.type',
    'MB.rectRing(MB.test.ring(id))',
    '{ rpm: 90, alt: 100 }',
    '// shown at 5pm: nothing else',
    'const L = points.length;',
    'const url = URL.createObjectURL(blob);'
  ];
  for (const line of rejected) assert.ok(breaks(line), 'should be rejected: ' + line);
  for (const line of allowed) assert.equal(breaks(line), null, 'should be allowed: ' + line);
});
