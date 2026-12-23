'use strict';
// The parity suite's own rules (no browser needed). The browser suites - the end-to-end specs under tests/e2e/ and
// the performance runs under tests/perf/ - are what proves the app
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
// The browser suites: the parity specs and the performance runs (tests/perf), which drive the same app through the
// same hooks and must survive the move for the same reason - a measurement of the new engine is worth nothing unless
// it is the same scenario the old one was measured on.
const BROWSER_SUITES = [path.join(ROOT, 'tests', 'e2e'), path.join(ROOT, 'tests', 'perf')];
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
  // a point the library holds in its own kind of object, read off something of the app's (MB.locate.fix, an event).
  // A project's own latlng is an array, so it is only ever read by its index or handed over whole: asking one for
  // .lat or .lng is asking the library's value object.
  [/\.\s*latlng\s*\.\s*(lat|lng)\b/, 'a point as the library\'s own value object (.latlng.lat)'],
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
  const files = BROWSER_SUITES.map(filesUnder).flat();
  assert.ok(files.length >= 5, 'the specs were found');
  assert.ok(files.some(f => /[\\/]perf[\\/]/.test(f)), 'the performance runs are held to this too');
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
    // a point the library holds in its own kind of object
    'MB.locate.fix.latlng.lat',
    "const east = info.latlng.lng;",
    'MB.search.marker._latlng.lat',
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
    'MB.test.location().at.lat',
    'MB.selected.mb.type',
    // a project's own point: an array, by its index or handed over whole
    'expect(f.latlng[0]).toBeCloseTo(39.5, 6);',
    'd.latlng = toLL(s.at);',
    'MB.restoreFeature({ type: \'marker\', latlng: [ll.lat, ll.lng] });',
    'const ll = MB.test.toLatLng(p.x, p.y); return ll.lat;',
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

/* ---------------------------------------------------------------- the address work, on its own
 * Where a tile is and what it is called is the app's own arithmetic (js/tiles.js, MB.tileAddress): every offline
 * area a user has downloaded is kept under the exact address it was fetched with, so those addresses have to go on
 * being the same ones after the map library is replaced. "It does not name the library" is a property of the source
 * itself, so it is read off the source - which is also the only way to say it about the whole module at once,
 * rather than about the few calls a test happens to make. */

test('nothing in the tile-address work names the map library or asks a layer of its own', () => {
  const src = read('js/tiles.js');
  // The preload at the end of the file is the other half of the module, and it does ask the map where the view is
  // (MB.map): that is the app's question about its own screen, not an address. Everything above it - all of
  // MB.tileAddress - may not even do that.
  const at = src.indexOf('MB.tilePrefetch');
  assert.ok(at > 0, 'js/tiles.js is still the addresses and the preload');
  const forbidden = [
    [/(^|[^\w$.])L\s*\./, 'the library global (L.x)'],
    [/(^|[^\w$.])L\s*\[/, 'the library global, by name (L["x"])'],
    [/MB\s*\.\s*baseLayer\b/, 'the base map on screen (MB.baseLayer)'],
    [/\.\s*getTileUrl\s*\(/, 'a layer asked for an address (.getTileUrl)'],
    [/\.\s*(project|unproject|latLngToPoint|pointToLatLng)\s*\(/, 'the library\'s own projection arithmetic'],
    [/\blive\b/, 'a live layer carried on a spec (.live)']
  ];
  const where = [[src, 'js/tiles.js'], [src.slice(0, at), 'the tile addresses in js/tiles.js']];
  for (const [text, what] of where) {
    for (const [re, names] of forbidden) {
      const line = text.split('\n').find(l => re.test(l));
      assert.equal(line, undefined, `${what} names ${names}: work it out instead\n  ${String(line).trim()}`);
    }
  }
  const addresses = src.slice(0, at);
  assert.ok(!/MB\s*\.\s*map\b/.test(addresses), 'and the addresses never ask the map itself anything');
  // and what it does instead is here: the arithmetic a WMS tile's box of ground is worked out by
  assert.match(addresses, /const wmsBox =/, 'a WMS tile\'s box of ground is this file\'s own');
});

/* ---------------------------------------------------------------- the cases the port has not reached yet
 * While the map library is being replaced the browser suite cannot pass whole, and tests/e2e/pending.js is the one
 * place that says which of its cases may be red, with the area of the app each is waiting for.
 * tests/e2e/support/app.js skips those cases, or (GENGIS_PENDING=audit) runs them and expects them to fail.
 *
 * What is held here is what makes that list worth anything:
 *   - no other case of the browser suites is skipped, failed or singled out by hand, so the list is the whole truth;
 *   - every spec goes through the hook, so a listed case cannot be missed in a spec that forgot to call it;
 *   - every spec file is run by some project and no run is narrowed by title, so a case cannot be parked by never
 *     being run at all;
 *   - every entry is well formed: a spec file that is there, a title or a pattern, one of the fixed areas;
 *   - the list is a subset of the copy frozen at the switch commit, whose digest is pinned below. A case that
 *     passed at the switch can therefore never be parked later: entries can only go. */

const E2E_DIR = path.join(ROOT, 'tests', 'e2e');
const PENDING = require('./e2e/pending');
const FROZEN = path.join(ROOT, 'tests', 'parity', 'pending-at-switch.json');
// The digest of tests/parity/pending-at-switch.json, printed by scripts/freeze-pending.js when it writes the file at
// the switch commit. Empty while there is no frozen file, which is only ever true before the switch (the list is
// empty then) and after the port is complete (both files are gone, and so is this section).
const PENDING_AT_SWITCH = '';

// The only skips the browser suites may hold, by file and by what the line says - never by line number, which
// moves. Each is a case the suite writes itself out of on purpose, with the reason it does so; everything else that
// has to be red while the engine is replaced belongs on the pending list.
const ALLOWED_SKIPS = [
  { file: 'tests/e2e/fixtures.spec.js', why: 'GENGIS_UPDATE_FIXTURES writes the fixture projects instead of checking them',
    line: /^test\.skip\(UPDATE, 'the fixtures are being written, not checked'\);$/ },
  { file: 'tests/e2e/tiles.spec.js', why: 'GENGIS_UPDATE_FIXTURES writes the pinned tile addresses instead of checking them',
    line: /^test\.skip\(UPDATE, 'the addresses are being written, not checked'\);$/ },
  { file: 'tests/e2e/wms-addresses.spec.js', why: 'GENGIS_UPDATE_FIXTURES writes the pinned WMS addresses instead of checking them',
    line: /^test\.skip\(UPDATE, 'the addresses are being written, not checked'\);$/ },
  { file: 'tests/e2e/support/app.js', why: 'the pending hook itself: it skips a listed case, or audits it as one that must still fail',
    line: /^(if \(AUDIT\) |else )test\.(fail|skip)\(true, `not ported yet: \$\{area\}/ }
];
// skip, fixme, fail and only, on whatever they are written on. The receiver is not named, because every way of
// reaching a run's own switches ends in one of these four calls: `test.skip(...)`, a chain in between
// (`test.describe.serial.only(...)`), the case's own information (`test.info().skip(true, '...')`, the `testInfo`
// argument of a case or a hook, a local name it was put in). A lint that named the receiver let all of those
// through, which is how a case could be parked with nothing on the list. Nothing in these suites calls a method of
// one of these four names for any other reason, so the plain form costs nothing.
const BY_HAND = [
  [/\.\s*(skip|fixme|fail)\s*\(/, 'a case skipped, fixmed or failed by hand'],
  [/\.\s*only\s*\(/, 'a case singled out with .only']
];

test('nothing in the browser suites is skipped, failed or singled out by hand: the pending list is the only way', () => {
  const seen = ALLOWED_SKIPS.map(() => 0);
  for (const file of BROWSER_SUITES.map(filesUnder).flat()) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    fs.readFileSync(file, 'utf8').split('\n').forEach((raw, i) => {
      const line = raw.trim();
      const broken = BY_HAND.find(([re]) => re.test(line));
      if (!broken) return;
      const allowed = ALLOWED_SKIPS.findIndex(a => a.file === rel && a.line.test(line));
      assert.ok(allowed >= 0, `${rel}:${i + 1} holds ${broken[1]}. A case that cannot pass while the engine is ` +
        'replaced goes on tests/e2e/pending.js with its area, and nothing else in these suites is skipped or ' +
        `singled out; if this line really belongs here, add it to ALLOWED_SKIPS with the reason.\n  ${line}`);
      seen[allowed]++;
    });
  }
  ALLOWED_SKIPS.forEach((a, i) => assert.ok(seen[i] > 0,
    `ALLOWED_SKIPS still allows a line in ${a.file} that is not there any more (${a.why}); take it out`));
});

test('every spec of the browser suite goes through the pending hook', () => {
  const specs = filesUnder(E2E_DIR).filter(f => f.endsWith('.spec.js'));
  assert.ok(specs.length >= 15, 'the specs were found');
  for (const file of specs) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    assert.match(fs.readFileSync(file, 'utf8'), /^(guard|pending)\(test\);$/m,
      `${rel} calls neither guard(test) nor pending(test), so a pending entry for one of its cases would never be ` +
      'read. (guard(test) calls the pending hook; a spec that wants nothing else calls pending(test).)');
  }
});

/* A case can also be parked by never running it at all: a spec file left out of every project, or a run narrowed by
 * the titles it matches. Both live in the Playwright configurations, so both are read here.
 *
 * The rule, in full: a project runs a spec file when the file is under that project's test directory, the project's
 * testMatch matches its path and the project's testIgnore does not; a project that names neither takes the
 * configuration's, and with neither of those Playwright's own default, which every *.spec.js file meets. Every spec
 * file must be run by at least one project. Sending a file to one project alone stays legal, because that is how
 * this suite is built - mobile.spec.js belongs to "mobile", the two worker specs to theirs, tiles.spec.js runs in
 * "chromium" and again in "dpr2" - what is caught is a file that no project runs at all. And grep or grepInvert is
 * refused wherever it is written: it leaves cases out by their titles, which is what tests/e2e/pending.js is for.
 *
 * Paths are matched as Playwright matches them (lib/util.js, createFileMatcher): the absolute path, with this
 * machine's own separators, and a pattern's lastIndex reset first. Only regular expressions are read; a glob string
 * would have to be matched the way Playwright matches one, so meeting one fails this test instead of being waved
 * through. */
function routingPatterns(where, value) {
  if (value === undefined || value === null) return null;
  const list = Array.isArray(value) ? value : [value];
  for (const v of list) {
    assert.ok(v instanceof RegExp, `${where}: this test reads regular expressions only (got ${typeof v}: ${v}). ` +
      'Write it as one, or teach this test how Playwright matches a glob.');
  }
  return list;
}
const anyMatches = (list, file) => list.some(re => { re.lastIndex = 0; return re.test(file); });

function runsFile(config, project, file, where) {
  const dir = path.resolve(ROOT, project.testDir || config.testDir || '.');
  if (path.relative(dir, file).startsWith('..')) return false;
  const match = routingPatterns(`${where}: testMatch`, project.testMatch !== undefined ? project.testMatch : config.testMatch);
  const ignore = routingPatterns(`${where}: testIgnore`, project.testIgnore !== undefined ? project.testIgnore : config.testIgnore);
  // no testMatch of anyone's own: Playwright's default, which every *.spec.js file of these suites meets
  if (match && !anyMatches(match, file)) return false;
  return !(ignore && anyMatches(ignore, file));
}

/* The configurations are read with Playwright stood in for, as the modules above are read with a stub of the map
 * library: `npm test` runs on a checkout where nothing is installed (the job that gates a push is a checkout, Node
 * and `npm test`, with no install step), and requiring a configuration pulls in @playwright/test. The stand-in is
 * the whole of what a configuration asks of it - defineConfig hands the object straight back, and devices answers
 * any device name with an empty set of options, which is all this test needs, since what it reads is the projects
 * and their routing. Everything else a configuration requires is loaded for real: the two configurations require
 * each other, and the port of the proxy that goes nowhere comes out of tests/e2e/support/noproxy.js (which starts
 * no server when it is required). Anything else it might ask for stops this test rather than passing unseen. */
const PLAYWRIGHT_STUB = { defineConfig: c => c, devices: new Proxy({}, { get: () => ({}) }) };
function loadConfig(rel) {
  const file = path.join(ROOT, rel);
  const asked = what => {
    if (what === '@playwright/test') return PLAYWRIGHT_STUB;
    assert.ok(what.startsWith('.'), `${rel} requires ${what}: this test reads a configuration with @playwright/test ` +
      'stood in for and its own files loaded for real; teach it about this one, or `npm test` stops working where ' +
      'nothing is installed.');
    const target = path.resolve(path.dirname(file), what);
    return /playwright.*config/i.test(path.basename(target))
      ? loadConfig(path.relative(ROOT, target)) : require(target);
  };
  const box = { exports: {} }; // (what the file will put its configuration into, as Node's own wrapper gives it)
  const wrapped = vm.runInThisContext(
    `(function (module, exports, require, __filename, __dirname) {${fs.readFileSync(file, 'utf8')}\n})`, { filename: file });
  wrapped(box, box.exports, asked, file, path.dirname(file));
  return box.exports;
}

test('every spec file is run by some project, and no run is narrowed by the titles it matches', () => {
  for (const rel of ['playwright.config.js', 'playwright.perf.config.js']) {
    const config = loadConfig(rel);
    assert.ok(Array.isArray(config.projects) && config.projects.length, `${rel}: the projects are listed`);
    // narrowing by title, at the top or in a project
    const holders = [[rel, config]].concat(config.projects.map(p => [`${rel}, project "${p.name}"`, p]));
    for (const [where, holder] of holders) {
      for (const key of ['grep', 'grepInvert']) {
        assert.equal(holder[key], undefined, `${where} sets ${key}, which leaves cases out of a run by their ` +
          'titles. A case that cannot pass while the engine is replaced goes on tests/e2e/pending.js with its ' +
          'area, where it is skipped by name and audited; nothing else drops a case.');
      }
    }
    const dir = path.resolve(ROOT, config.testDir);
    const specs = filesUnder(dir).filter(f => f.endsWith('.spec.js'));
    assert.ok(specs.length, `${rel}: ${config.testDir} holds spec files`);
    for (const file of specs) {
      const by = config.projects.filter((p, i) => runsFile(config, p, file, `${rel}, project "${p.name || i}"`));
      assert.ok(by.length, `${path.relative(ROOT, file).replace(/\\/g, '/')} is run by no project of ${rel}: no ` +
        'project matches it, or the only ones that would are told to ignore it. A spec nothing runs is a whole ' +
        'file of cases parked with nothing on tests/e2e/pending.js to say so.');
    }
  }
});

test('every entry of the pending list names a spec that is there, a title or a pattern, and one of the fixed areas', () => {
  assert.ok(Array.isArray(PENDING.AREAS) && PENDING.AREAS.length, 'the areas are listed');
  assert.deepEqual(PENDING.AREAS, Array.from(new Set(PENDING.AREAS)), 'each area is named once');
  for (const area of PENDING.AREAS) assert.match(area, /^[a-z]{3,10}$/, `${area}: an area is one short word`);
  assert.ok(Array.isArray(PENDING.ENTRIES), 'the entries are a list');
  const seen = new Set();
  PENDING.ENTRIES.forEach((e, i) => {
    const where = `tests/e2e/pending.js entry ${i + 1}`;
    assert.ok(Array.isArray(e) && e.length === 3, `${where}: [spec file, title or pattern, area]`);
    const [spec, match, area] = e;
    assert.match(String(spec), /^[\w.-]+\.spec\.js$/, `${where}: a spec file of tests/e2e (got ${spec})`);
    assert.ok(fs.existsSync(path.join(E2E_DIR, spec)), `${where}: tests/e2e/${spec} is not there`);
    assert.ok((typeof match === 'string' && match.trim()) || match instanceof RegExp,
      `${where}: a case's title, or a regular expression for a family of them`);
    // A pattern is asked the same question of one case after another, so it must answer the same way every time:
    // with g or y it carries its own lastIndex from one call to the next and matches every other case only.
    if (match instanceof RegExp) {
      assert.ok(!/[gy]/.test(match.flags), `${where}: a pattern with the ${/g/.test(match.flags) ? 'g' : 'y'} flag ` +
        'keeps its own place between cases and would match every other one; take the flag off.');
    }
    assert.ok(PENDING.AREAS.includes(area), `${where}: ${area} is not one of the areas (${PENDING.AREAS.join(', ')})`);
    const key = `${spec}\u0000${match instanceof RegExp ? 're:' + match.source + '/' + match.flags : 't:' + match}\u0000${area}`;
    assert.ok(!seen.has(key), `${where}: the same entry is on the list twice`);
    seen.add(key);
  });
});

// How an entry is compared with the frozen copy: by what it matches, not by where it sits in the list.
const pendingKey = ([spec, match, area]) => (match instanceof RegExp
  ? `pattern\u0000${spec}\u0000${match.source}\u0000${match.flags}\u0000${area}`
  : `title\u0000${spec}\u0000${match}\u0000\u0000${area}`);
const frozenKey = e => `${e.kind}\u0000${e.spec}\u0000${e.match}\u0000${e.flags || ''}\u0000${e.area}`;

test('the pending list is a subset of the one frozen at the switch, and that file is still the one that was frozen', () => {
  if (!fs.existsSync(FROZEN)) {
    // Before the switch commit: nothing is pending, so there is nothing to freeze. After the port: both files are
    // gone, and this section goes with them.
    assert.equal(PENDING.ENTRIES.length, 0,
      'tests/e2e/pending.js has entries but tests/parity/pending-at-switch.json is not there. The list is only ' +
      'worth something against the copy frozen at the switch: run node scripts/freeze-pending.js and pin the ' +
      'digest it prints.');
    assert.equal(PENDING_AT_SWITCH, '', 'a digest is pinned here but the frozen file is gone; put it back, or ' +
      'empty PENDING_AT_SWITCH in the commit that deletes both lists');
    return;
  }
  // The digest is taken as the fixtures' are: line endings out first, so a checkout with CRLF is the same file.
  const text = fs.readFileSync(FROZEN, 'utf8');
  const digestOfFrozen = require('crypto').createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
  assert.ok(PENDING_AT_SWITCH, 'tests/parity/pending-at-switch.json is there but no digest is pinned here: paste ' +
    'the line scripts/freeze-pending.js printed into PENDING_AT_SWITCH');
  assert.equal(digestOfFrozen, PENDING_AT_SWITCH,
    'tests/parity/pending-at-switch.json is not the file that was frozen at the switch. It is written once and ' +
    'never edited: without that, a case that passed at the switch could be added to it and parked afterwards.');

  const frozen = JSON.parse(text);
  assert.ok(Array.isArray(frozen.entries) && frozen.entries.length, 'the frozen list holds the entries of the switch');
  const was = new Set(frozen.entries.map(frozenKey));
  for (const e of PENDING.ENTRIES) {
    assert.ok(was.has(pendingKey(e)), `tests/e2e/pending.js parks a case that was not pending at the switch: ` +
      `${e[0]} | ${e[1]} | ${e[2]}. The list may only shrink - that case passed when the engine changed, so a ` +
      'failure in it now is a regression to fix, not an entry to add.');
    assert.ok(frozen.areas.includes(e[2]), `${e[2]} is not an area of the switch: the areas are fixed with the list`);
  }
  console.log(`pending: ${PENDING.ENTRIES.length} of the ${frozen.entries.length} cases frozen at the switch are ` +
    `still listed, in ${new Set(PENDING.ENTRIES.map(e => e[2])).size} areas`);

  /* The app's own half, when the switch commit brings it: js/mapkit/pending.js holds the areas the running app
   * refuses, one per temporary stand-in. Tie the two here, in this test, once that file exists: read its area list
   * (MB.pending.areas) the way styleCatalogs() below loads a module with a stub library, and assert that every area
   * with an entry in tests/e2e/pending.js is still on the app's list, and that an area the app no longer names has
   * no entries left. Both files are deleted together when the port is complete. */
});

/* ---------------------------------------------------------------- the fixture projects
 * tests/fixtures/projects holds a hand-written project per area and, beside it, the file the app saves after
 * opening it. The browser suite (tests/e2e/fixtures.spec.js) proves those files still open and save back as
 * themselves; what is checked here needs no browser: that they are still the files that were generated, and that
 * between them they use every style the app offers - a fixture that misses one proves nothing about it. */

const crypto = require('crypto');
const fixtures = require('./fixtures/projects');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
// Writing the fixtures is something a person does once, reads, and commits; a build machine only ever checks them.
const UPDATE = !!process.env.GENGIS_UPDATE_FIXTURES && !process.env.CI;

test('the fixtures are never rewritten by a test run on a build machine', () => {
  assert.ok(!(process.env.GENGIS_UPDATE_FIXTURES && process.env.CI),
    'GENGIS_UPDATE_FIXTURES is set with CI: a build machine checks the fixtures and never writes them, or a run ' +
    'would quietly agree with whatever the code does now.');
});

// Every file a generator writes, with the digest of the copy that was generated, read and committed. The digest is
// the whole of the guarantee: without it, regenerating the fixtures makes every test agree with whatever the code
// does at that moment, however the saved format or a tile address has changed. Changing a fixture therefore means
// changing the line beside it here, in the same commit, which is where a reviewer is asked to look.
//
// Line endings are taken out first: nothing pins them for these files (there is no .gitattributes), so a checkout
// on Windows may have CRLF where the build machine has LF, and that is the same fixture.
const digest = rel => crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(FIXTURES, rel), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
const GENERATED = {
  'projects/shapes.gengis': '7f60654253ca5ecb121607e51360b36d93eb42c1056b691d62403693e5b3e516',
  'projects/markers-text.gengis': '720585fe500586a12c08bc22388d47c9cd46de7feffced05d94e064524d92668',
  'projects/images-ink.gengis': '71f93a063ec76f68b889a62c1c7ec957b9e56a67841a0450106c271e104b2060',
  'projects/settings.gengis': '009ce6d1cba2583fe6cdfc58049ffb668304e8174d49a9e409af53bbdc7b818e',
  'projects/sparse.expected.gengis': '0fe61e04c5ca609e02413d60694960f0422f79e7d3f7e5e835e305c0daae1aad',
  'projects/schema1.expected.gengis': '2489dd2242e8e84ca5fac7a302633a0bf2816f38567739150d4e7003c26660ab',
  'tiles/urls.json': '3d39ef3b91073bed5d68134c82f057fa0a22c075b2e61aec58fb9277f4d4f43d',
  'tiles/wms-engine.json': 'f599ce9cf4b48dcc7c82cf54efb121455b0c17e2b25bc0b74d688230764c4bc6',
  'tiles/atak-providers.json': '425064356f1959451249e6a05bd1aa1e08b88d857b9a949da00b547298870e52',
  'tiles/templates.json': 'c0778c28c87478c4f72cf2f01eee7bd0b56b5918f7c4c84eacd55b32166e7b00'
};

// The files a generator writes, as they are on disk: every saved project (a .gengis beside its hand-written
// source or its .in.json), and everything among the tile fixtures but the ones written by hand - the provider
// definitions and the MOBAC sources they are read with. A file added here later and left out of GENERATED would
// be a fixture nothing pins, so the two lists are held to each other.
const HAND_WRITTEN_TILES = ['providers.json'];
function generatedOnDisk() {
  const out = fs.readdirSync(path.join(FIXTURES, 'projects')).filter(f => f.endsWith('.gengis')).map(f => 'projects/' + f);
  for (const e of fs.readdirSync(path.join(FIXTURES, 'tiles'), { withFileTypes: true })) {
    if (e.isFile() && !HAND_WRITTEN_TILES.includes(e.name)) out.push('tiles/' + e.name);
  }
  return out.sort();
}

// The build the fixture projects were saved by. They are frozen on purpose: they are what a user's saved project
// looks like, and the app must go on reading them.
const FROZEN_AT = '0.21.3';

test('every generated fixture is the file that was generated, read and committed', () => {
  assert.deepEqual(Object.keys(GENERATED).sort(), generatedOnDisk(),
    'every file a generator writes has a digest here, and every digest here is of a file that is still there');
  for (const rel of Object.keys(GENERATED)) {
    assert.equal(digest(rel), GENERATED[rel],
      `tests/fixtures/${rel} is not the file this test was written against. If it was regenerated on purpose ` +
      '(GENGIS_UPDATE_FIXTURES=1), read what changed in it and put its new digest in GENERATED, in the same commit.');
  }
  for (const name of fixtures.all()) {
    const p = fixtures.saved(name);
    assert.equal(p.format, 'gengis-project', name + ' is a project file');
    assert.equal(p.schema, 2, name + ' is of the current schema');
    assert.equal(p.generator && p.generator.version, FROZEN_AT, `${name} was saved by GenGIS ${p.generator && p.generator.version}, and the fixtures are frozen at ${FROZEN_AT}`);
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
 * one tile's address is the library's own work, and is pinned in the browser (tests/e2e/tiles.spec.js).
 *
 * templates.json is the current engine's shape, not a cross-engine oracle: its option names (keepBuffer,
 * updateInterval, zoomOffset, crossOrigin) and its kinds ("quadkey" and "blended" come from the two classes the app
 * builds with TileLayer.extend) are this library's own vocabulary. It is a regression pin for as long as the app
 * draws with this library, and it is deleted with it. What has to survive the move is urls.json: the addresses. */

const TILES_DIR = path.join(ROOT, 'tests', 'fixtures', 'tiles');
const tilesJson = f => JSON.parse(fs.readFileSync(path.join(TILES_DIR, f), 'utf8'));
const PROVIDERS = tilesJson('providers.json').providers;

// Leaflet 1.9.4's own option names: the options of Layer, GridLayer, TileLayer and TileLayer.WMS together
// (vendor/leaflet/leaflet.js). Telling a WMS request parameter from an option of the layer - which an imported file
// or a project must never be able to set - is asked of these names, and js/mapsources.js holds its own frozen copy
// of them rather than reading them off the class, so that the question outlives the library. The test below reads
// that copy against this one.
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
  // A box of ground: valid when its two corners are two finite numbers each, as the library itself demands (a
  // provider's bounds are raw data and may hold anything at all).
  const validCorners = raw => Array.isArray(raw) && raw.length === 2 &&
    raw.every(c => Array.isArray(c) && c.length === 2 && c.every(v => typeof v === 'number' && isFinite(v)));
  const L = {
    tileLayer,
    latLngBounds: raw => ({ isValid: () => validCorners(raw), __bounds: raw }),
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

test('every base map hands the map library (this one) the same address template, options and parameters as always', () => {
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

/* ---------------------------------------------------------------- the same base maps as plain data
 * MB.baseMapSpec (js/store.js) describes a base map without the library: the layer above is built from it, and the
 * offline areas and the next map library are to work a tile's address out of it. Two things make that worth
 * anything - the spec holds nothing of the library, and the layer really follows it - so both are held here. */

// Every value of a spec is data: it is walked against its own JSON round trip, so a function, an undefined, a number
// JSON cannot hold, or an object the library made (the recording library's bounds and its EPSG:4326, which hold a
// method and a sentinel string) shows up either as a value that is not data or as a key the round trip lost.
function dataOnly(where, v, copy) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') {
    if (typeof v === 'number') assert.ok(Number.isFinite(v), where + ': a number JSON can hold');
    assert.equal(copy, v, where + ': kept as it is by a JSON round trip');
    return;
  }
  assert.ok(v && typeof v === 'object', `${where}: a ${typeof v} is not data`);
  // Only a plain object or an array. A Map, a Set or an instance of a class keeps its contents where a JSON round
  // trip cannot see them, so the keys below would find nothing to disagree about. (The modules run in a sandbox of
  // their own, so what a value is made from is read off its prototype by name and not by identity.)
  const proto = Object.getPrototypeOf(v), made = proto === null ? 'Object' : ((proto.constructor && proto.constructor.name) || '');
  assert.ok(made === 'Object' || made === 'Array', `${where}: a plain object or an array, not a ${made || 'nameless kind'}`);
  assert.equal(Array.isArray(v), Array.isArray(copy), where + ': an array stays an array');
  const keys = Object.keys(v);
  assert.deepEqual(keys, Object.keys(copy || {}), where + ': the same keys after a JSON round trip');
  keys.forEach(k => dataOnly(where + '.' + k, v[k], copy[k]));
}

test('every base map is plain data as well (MB.baseMapSpec), with what a tile\'s address is made of', () => {
  const MB = storeWithRecordingLibrary();
  const data = v => JSON.parse(JSON.stringify(v)); // (the module runs in a sandbox of its own: compared by its contents)
  const spec = key => {
    const s = MB.baseMapSpec(key);
    assert.ok(s, key + ': a spec');
    dataOnly(key, s, JSON.parse(JSON.stringify(s)));
    assert.ok(['xyz', 'quadkey', 'wms', 'blended'].includes(s.kind), key + ': a kind the address work knows (' + s.kind + ')');
    assert.ok(s.url && !/\{key\}/.test(s.url), key + ': an address template with the key already in it');
    return s;
  };

  // the same base maps the template test above pins: the built-in ones, every CARTO label choice and a key that has
  // to be encoded, and one custom provider per way an address can be built
  for (const key of Object.keys(MB.basemaps)) spec(key);
  const carto = Object.keys(MB.basemaps).filter(k => MB.basemaps[k].keyGroup === 'carto');
  const labels = MB.builtinKeyGroups.carto.options[0].choices.map(c => c[0]);
  for (const key of carto) {
    for (const opt of labels) { MB.settings.keys = { cartoLabels: opt }; spec(key); }
    MB.settings.keys = { carto: 'a b&c', cartoLabels: 'all' };
    assert.ok(spec(key).url.endsWith('?key=a%20b%26c'), key + ': the key is in the template');
  }
  MB.settings.keys = {};
  for (const p of PROVIDERS) spec('custom:' + p.id);

  // and it says the things an address cannot be worked out without
  assert.equal(spec('custom:big512').options.tileSize, 512);
  assert.equal(spec('custom:big512').options.zoomOffset, -1, '512 px tiles are the grid one level up');
  assert.equal(spec('custom:tms').options.tms, true);
  assert.deepEqual(data(spec('custom:list').options.subdomains), ['mt0', 'mt1', 'mt2', 'mt3']);
  assert.equal(spec('custom:quad').kind, 'quadkey');
  assert.deepEqual(data(spec('custom:bounded').bounds), [[40.4, -74.3], [41, -73.6]], 'its coverage, as plain corners');
  assert.equal(spec('custom:bounded').options.minZoom, 6);
  assert.equal(spec('custom:wms130geo').kind, 'wms');
  assert.equal(spec('custom:wms130geo').crs, 'EPSG:4326', 'the projection by name, not the library\'s object');
  assert.equal(spec('custom:wms130').crs, '');
  assert.deepEqual(data(spec('custom:wmsfull').params), { time: '2024-01-01' });
  assert.equal(spec('custom:wmsfull').options.version, '1.3.0');
  const blend = spec('custom:blend');
  assert.equal(blend.kind, 'blended');
  assert.deepEqual(data(blend.alphas), [1, 0.45]);
  assert.equal(blend.sublayers.length, 2);
  assert.deepEqual(data(blend.sublayers[1].subdomains), ['o1', 'o2']);
  assert.equal(blend.sublayers[1].tms, true);

  // and there is no spec for what is not a base map
  assert.equal(MB.baseMapSpec('custom:no-such-provider'), null);
  assert.equal(MB.baseMapSpec('nosuchbasemap'), null);
  assert.equal(MB.baseMapSpec(''), null);
  assert.equal(MB.buildBaseLayer('nosuchbasemap'), null);
});

test('a coverage that is not two pairs of numbers is no coverage, and a name of Object\'s own is no base map', () => {
  const MB = storeWithRecordingLibrary();
  const data = v => JSON.parse(JSON.stringify(v));
  // A provider's bounds are raw data: an imported file or a project file can carry anything at all, and the map
  // library reads a box of ground its own way - handed ['a','b'] it works its way into its own stack. Written here
  // and not in the fixtures: these are the shapes a file should never have.
  const xyz = (id, bounds) => ({ id, name: id, type: 'xyz', url: 'https://t.example.com/' + id + '/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 19, tileSize: 256, key: '', attribution: 'test fixture', bounds });
  const local = [xyz('two-words', ['a', 'b']), xyz('one-corner', [[1, 2]]), xyz('a-word-in-a-corner', [[1, 2], [3, 'x']]),
    xyz('no-number', [[1, 2], [3, Infinity]]), xyz('nested', [[[1, 2], [3, 4]], [5, 6]]),
    // numbers written as words, which is how a form or a CSV hands them over, and the shapes in between
    xyz('digit-words', [['40.4', '-74.3'], ['41', '-73.6']]), xyz('one-digit-word', [[40.4, -74.3], ['41', -73.6]]),
    xyz('three-in-a-corner', [[1, 2, 3], [4, 5]]), xyz('one-in-a-corner', [[1], [4, 5]]),
    xyz('no-corners', [null, null]), xyz('no-numbers', [[null, null], [1, 2]]), xyz('not-a-number', [[NaN, 2], [3, 4]]),
    // ('ab' has a length of 2, as two corners do)
    xyz('no-box', 'the whole world'), xyz('two-letter-word', 'ab'),
    xyz('an-object', { south: 1, west: 2, north: 3, east: 4 }), xyz('nothing', null),
    xyz('real', [[40.4, -74.3], [41, -73.6]])];
  MB.settings.providers = local;
  MB.getProvider = id => local.find(p => p.id === id);
  for (const p of local.slice(0, -1)) { // all but the one real box below
    const spec = MB.baseMapSpec('custom:' + p.id);
    assert.equal('bounds' in spec, false, p.id + ': no coverage at all, rather than one the library cannot read');
    const layer = MB.buildBaseLayer('custom:' + p.id);
    assert.ok(layer, p.id + ': the base map is still built');
    assert.equal(layer.options.bounds, undefined, p.id + ': and the library is handed none');
  }
  assert.deepEqual(data(MB.baseMapSpec('custom:real').bounds), [[40.4, -74.3], [41, -73.6]], 'two real corners are kept');

  // and a key that is a name every object has is not a base map: it used to answer with a spec that had no address
  for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(MB.baseMapSpec(key), null, key + ': no spec');
    assert.equal(MB.buildBaseLayer(key), null, key + ': and no layer');
  }
  assert.ok(MB.baseMapSpec('osm'), 'a base map the app really has is one all the same');
});

test('only a base map addressed by a template of its own is 512 px: a WMS or blended provider of that size is left as it is', () => {
  const MB = storeWithRecordingLibrary();
  // Providers written here and not in the fixtures: the settings form lets a WMS source be given a tile size, and a
  // hand-made multi-layer source can carry one too. The 512 px grid (tileSize with zoomOffset: -1, one level
  // coarser) belongs to an address the app fills in itself; a WMS tile's box of ground and a blended source's
  // sublayers are not that, so neither takes it - which is what MB.tileAddress.level reads.
  const local = [
    { id: 'big-wms', name: 'WMS, 512 px', type: 'wms', url: 'https://wms.example.com/wms', layers: 'a', version: '1.3.0', format: 'image/png', tileSize: 512, maxZoom: 19, key: '', attribution: 'test fixture' },
    { id: 'big-multi', name: 'Blended, 512 px', type: 'multi', url: 'https://tiles.example.com/a/{z}/{x}/{y}.png', tileSize: 512, maxZoom: 18, alphas: [1], key: '', attribution: 'test fixture',
      sublayers: [{ type: 'xyz', url: 'https://tiles.example.com/a/{z}/{x}/{y}.png', subdomains: 'abc', minZoom: 0, maxZoom: 18, tileSize: 512, format: 'image/png' }] },
    { id: 'big-xyz', name: 'XYZ, 512 px', type: 'xyz', url: 'https://tiles.example.com/b/{z}/{x}/{y}.png', subdomains: 'abc', tileSize: 512, maxZoom: 20, key: '', attribution: 'test fixture' }
  ];
  MB.settings.providers = local;
  MB.getProvider = id => local.find(p => p.id === id);
  for (const id of ['big-wms', 'big-multi']) {
    const s = MB.baseMapSpec('custom:' + id);
    assert.equal(s.options.tileSize, undefined, id + ': no tile size of its own');
    assert.equal(s.options.zoomOffset, undefined, id + ': and no level to shift, so its grid is the map\'s own');
    assert.equal(MB.buildBaseLayer('custom:' + id).options.tileSize, undefined, id + ': the layer the app builds says the same');
  }
  const xyz = MB.baseMapSpec('custom:big-xyz');
  assert.equal(xyz.options.tileSize, 512, 'a plain address template does take it');
  assert.equal(xyz.options.zoomOffset, -1);
});

test('the base map the app builds is the one its spec describes, and nothing else', () => {
  const MB = storeWithRecordingLibrary();
  // the spec the app reads, edited on its way to buildBaseLayer: what the library is handed has to follow the edit,
  // or the layer is being built from something other than the spec
  const real = MB.baseMapSpec;
  let edit = s => s;
  MB.baseMapSpec = key => { const s = real(key); return s && edit(s); };
  const built = (key, fn) => { edit = fn || (s => s); const l = MB.buildBaseLayer(key); edit = s => s; return l; };

  const url = built('osm', s => Object.assign(s, { url: 'https://edited.example.com/{z}/{x}/{y}.png' }));
  assert.equal(url.url, 'https://edited.example.com/{z}/{x}/{y}.png');
  const opts = built('osm', s => { s.options.maxZoom = 7; s.options.tileSize = 512; return s; });
  assert.equal(opts.options.maxZoom, 7);
  assert.equal(opts.options.tileSize, 512);

  // the kind picks the class, both ways round
  assert.equal(built('custom:letters', s => Object.assign(s, { kind: 'quadkey' })).kind, 'quadkey');
  assert.equal(built('custom:quad').kind, 'quadkey');
  assert.equal(built('custom:quad', s => Object.assign(s, { kind: 'xyz' })).kind, 'xyz');
  assert.equal(built('custom:blend', s => Object.assign(s, { kind: 'xyz' })).kind, 'xyz');

  // the coverage area, as the library was given it (the recording library keeps the corners it was made from), for
  // every kind of source and not only for the one fixture provider that has one
  assert.deepEqual(built('custom:bounded').options.bounds.__bounds, [[40.4, -74.3], [41, -73.6]]);
  assert.deepEqual(built('custom:bounded', s => Object.assign(s, { bounds: [[1, 2], [3, 4]] })).options.bounds.__bounds, [[1, 2], [3, 4]]);
  assert.equal('bounds' in built('custom:bounded', s => { delete s.bounds; return s; }).options, false);
  assert.deepEqual(built('custom:letters', s => Object.assign(s, { bounds: [[1, 2], [3, 4]] })).options.bounds.__bounds, [[1, 2], [3, 4]]);
  assert.deepEqual(built('custom:wms111', s => Object.assign(s, { bounds: [[1, 2], [3, 4]] })).options.bounds.__bounds, [[1, 2], [3, 4]], 'a WMS source too');
  assert.deepEqual(built('custom:blend', s => Object.assign(s, { bounds: [[1, 2], [3, 4]] })).options.bounds.__bounds, [[1, 2], [3, 4]], 'and a blended one');
  // corners that are no corners: a provider's bounds are raw data, and the box is only taken when the library made
  // one of it (the layer is then asked for the whole world, as a provider with no coverage area is)
  for (const bad of [['a', 'b'], [[1, 2], [3]], [[1, 2], ['x', 4]], [[1, 2], [3, NaN]]]) {
    assert.equal('bounds' in built('custom:bounded', s => Object.assign(s, { bounds: bad })).options, false, 'bounds ' + JSON.stringify(bad) + ' is no box of ground');
  }

  // the options reach every kind of layer, not only the plain tiles: 512 px tiles among them
  for (const key of ['custom:wms111', 'custom:blend', 'custom:quad']) {
    const big = built(key, s => { s.options.tileSize = 512; s.options.zoomOffset = -1; return s; });
    assert.equal(big.options.tileSize, 512, key + ': the tile size the spec names');
    assert.equal(big.options.zoomOffset, -1, key + ': and the level its grid is on');
  }

  // WMS: the projection by name becomes the library's own, and the extra parameters are sent as parameters
  assert.equal(built('custom:wms130geo').options.crs, '<the library\'s EPSG:4326>');
  assert.equal('crs' in built('custom:wms130geo', s => Object.assign(s, { crs: '' })).options, false);
  assert.deepEqual(built('custom:wmsfull', s => Object.assign(s, { params: { time: '1999-12-31' } })).params, { time: '1999-12-31' });
  assert.equal(built('custom:wmsfull', s => { delete s.params; return s; }).params, null);

  // a blended source: its sub-layers and their opacities, as the spec lists them
  const blend = built('custom:blend', s => { s.sublayers = [{ url: 'https://one.example.com/{z}/{x}/{y}.png', subdomains: 'abc', minZoom: 0, maxZoom: 9 }]; s.alphas = [0.5]; return s; });
  assert.equal(blend.kind, 'blended');
  assert.deepEqual(blend.alphas, [0.5]);
  assert.equal(blend.url, 'https://one.example.com/{z}/{x}/{y}.png');
  // and a source that says it blends layers but lists none is plain tiles, never a blended layer with nothing in it
  const nosubs = (id, sublayers) => Object.assign({ id, name: 'Says multi, lists nothing', type: 'multi', url: 'https://tiles.example.com/none/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 19, tileSize: 256, key: '' }, sublayers ? { sublayers } : {});
  MB.settings = Object.assign({}, MB.settings, { providers: PROVIDERS.concat([nosubs('empty', []), nosubs('nolist')]) });
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  for (const id of ['empty', 'nolist']) {
    assert.equal(MB.baseMapSpec('custom:' + id).kind, 'xyz', id + ': plain tiles');
    assert.equal(MB.baseMapSpec('custom:' + id).sublayers, undefined, id + ': and no sub-layers');
    assert.equal(built('custom:' + id).kind, 'xyz', id + ': the layer too');
  }

  // no spec, no layer
  assert.equal(MB.buildBaseLayer('custom:no-such-provider'), null);
});

// "and nothing else" said as a question the code cannot talk its way out of: every base map built while the spec
// handed over is another base map's. If buildBaseLayer reads one thing of its own - a provider's URL, its tms, its
// maxZoom, or what kind of source it is - the layer it makes is a mixture of the two, and the pair that differs in
// that one thing shows it. The pin above can only catch what an edited value is used for; this catches a value
// taken from somewhere else entirely.
test('a base map built from another one\'s spec is that other base map, in every detail', () => {
  const MB = storeWithRecordingLibrary();
  const real = MB.baseMapSpec;
  let instead = null;
  MB.baseMapSpec = key => real(instead || key);
  const keys = Object.keys(MB.basemaps).concat(PROVIDERS.map(p => 'custom:' + p.id));
  const own = {};
  for (const key of keys) { instead = null; own[key] = handedOver(MB.buildBaseLayer(key)); }
  for (const asked of keys) {
    for (const spec of keys) {
      instead = spec;
      assert.deepEqual(handedOver(MB.buildBaseLayer(asked)), own[spec],
        `${asked} built from ${spec}'s spec must be ${spec} and nothing of ${asked}`);
    }
  }
});

test('a spec is a copy: nothing that reads one can write into the user\'s own providers', () => {
  const MB = storeWithRecordingLibrary();
  const was = JSON.parse(JSON.stringify(PROVIDERS));
  const spec = MB.baseMapSpec('custom:bounded');
  spec.bounds[0][0] = 1; spec.bounds.push([9, 9]);
  const blend = MB.baseMapSpec('custom:blend');
  blend.alphas[0] = 0.1; blend.sublayers[1].url = 'https://elsewhere.example.com/{z}/{x}/{y}.png';
  blend.sublayers[1].subdomains.push('o3');
  const list = MB.baseMapSpec('custom:list');
  list.options.subdomains.length = 1;
  // one subdomain written as a list of one: the shape that used to come back as the user's own array
  MB.settings = Object.assign({}, MB.settings, { providers: PROVIDERS.concat([{ id: 'onesub', name: 'One server', type: 'xyz', url: 'https://{s}.tiles.example.com/one/{z}/{x}/{y}.png', subdomains: ['mt0'], maxZoom: 19, tileSize: 256, key: '' }]) });
  MB.getProvider = id => MB.settings.providers.find(p => p.id === id);
  const one = MB.settings.providers.find(p => p.id === 'onesub');
  MB.baseMapSpec('custom:onesub').options.subdomains.push('mt9');
  assert.deepEqual(JSON.parse(JSON.stringify(one.subdomains)), ['mt0'], 'a single subdomain stays the one the user entered');
  assert.deepEqual(JSON.parse(JSON.stringify(PROVIDERS)), was, 'the providers are as they were');
  // and the spec the next reader gets is the provider's own again
  assert.deepEqual(JSON.parse(JSON.stringify(MB.baseMapSpec('custom:bounded').bounds)), [[40.4, -74.3], [41, -73.6]]);
  assert.deepEqual(JSON.parse(JSON.stringify(MB.baseMapSpec('custom:blend').alphas)), [1, 0.45]);
});

test('the tile-layer option names js/mapsources.js holds are the map library\'s own, every one of them', () => {
  const src = read('js/mapsources.js');
  const list = src.match(/const LIB_OPTIONS = \[[\s\S]*?\];/);
  assert.ok(list, 'js/mapsources.js writes the names out');
  const mine = list[0].match(/'[A-Za-z]+'/g).map(s => s.slice(1, -1));
  assert.deepEqual(mine.slice().sort(), Object.keys(WMS_OPTIONS).sort(),
    'one name missing lets an imported file or a project set an option of the layer itself (an "attribution" among ' +
    'them puts a file\'s own HTML into the credits); one name too many drops a request parameter a WMS server was ' +
    'really asked with, which changes the picture that comes back');
  assert.equal(new Set(mine).size, mine.length, 'and each name is written once');
  assert.ok(!/TileLayer\s*\.\s*WMS/.test(src), 'and none of them is read off the library any more');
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

/* ---------------------------------------------------------------- the pinned addresses, worked out again by hand
 * urls.json is what the migration is measured against: whatever draws the map next must ask for these same
 * addresses, or every offline area a user has downloaded (kept under the address it was fetched with) is lost. It
 * was recorded from the running app, so here it is worked out a second time from the provider definitions and
 * plain slippy-map arithmetic written out below - which tile a point falls in, the quadkey, the subdomain, the row
 * counted from the south, the WMS bounding box - with none of the app's own code in the way. A fixture recorded
 * from the thing it is meant to hold to account is worth little; this is what makes it an address and not a
 * recording.
 *
 * Three things in urls.json are the current engine's doing, and are written down here as such:
 *   - the subdomain for a tile is chosen by (x + y) % count;
 *   - `zoomAt` is the map being pulled into the base map's own zoom range (a provider whose range starts at 6
 *     cannot be looked at from zoom 3, and one that ends at 14 cannot be looked at from 17);
 *   - the WMS `bbox` numbers come out of a floating-point projection, so they are compared to a tolerance rather
 *     than as text. The tolerance this test uses is 1e-5 m for EPSG:3857 and 1e-9 degrees for EPSG:4326 (the
 *     browser spec compares the same boxes against the fixture to 5e-6 m and 5e-10 degrees, which is the nearest
 *     toBeCloseTo gives). One pixel at the deepest zoom these fixtures use (17) is 1.19 m, or 1.07e-5 degrees, so
 *     both are far under anything that could be seen on the map: five orders of magnitude for the one in meters,
 *     four for the one in degrees. */

// The built-in base maps, copied by hand from js/store.js (the point of the exercise: a typo in either is a
// mismatch here).
const BUILTIN = {
  osm: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19 },
  hot: { url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', maxZoom: 19 },
  topo: { url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', maxZoom: 17 },
  cartoLight: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png', maxZoom: 20 },
  cartoDark: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png', maxZoom: 20 },
  cartoVoyager: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', maxZoom: 20 },
  esriSat: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', maxZoom: 19 },
  cyclosm: { url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', maxZoom: 20 }
};
// The places and zooms the fixture was recorded at (tests/e2e/tiles.spec.js).
const SPOTS = [{ zoom: 3, lat: 10, lng: 20 }, { zoom: 12, lat: 40.7128, lng: -74.006 }, { zoom: 17, lat: -33.8688, lng: 151.2093 }];

const RAD = Math.PI / 180, EARTH = 6378137;
// Which tile of the 256 px grid at zoom z a point falls in (the slippy-map formula, as every tile server states it).
function tileOf(lat, lng, z) {
  const n = 2 ** z, r = lat * RAD;
  return { x: Math.floor((lng + 180) / 360 * n), y: Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n) };
}
// The north-west corner of a tile, in degrees, and a point in web-mercator meters.
const tileCornerLL = (x, y, z) => ({ lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD, lng: x / 2 ** z * 360 - 180 });
const mercator = ll => ({ x: EARTH * ll.lng * RAD, y: EARTH * Math.log(Math.tan(Math.PI / 4 + ll.lat * RAD / 2)) });
// A tile's quadkey: one digit per level, x in bit 0 and y in bit 1.
function quadkeyOf(x, y, z) {
  let q = '';
  for (let i = z; i > 0; i--) { const m = 1 << (i - 1); q += ((x & m) ? 1 : 0) + ((y & m) ? 2 : 0); }
  return q;
}
// The subdomains of a provider: a list when it is written as one, otherwise the letters of the word.
const subsOf = s => (/[\s,]/.test(String(s || '').trim()) ? String(s).trim().split(/[\s,]+/) : String(s || 'abc').split(''));

// One tile's address from a template, filled in by hand.
function addressOf(template, t, subs, dpr, key, tms) {
  const flipped = 2 ** t.z - 1 - t.y;
  return String(template)
    .replace(/\{key\}/g, encodeURIComponent(key || ''))
    .replace(/\{s\}/g, subs[(t.x + t.y) % subs.length])
    .replace(/\{q\}/g, quadkeyOf(t.x, t.y, t.z))
    .replace(/\{z\}/g, String(t.z))
    .replace(/\{x\}/g, String(t.x))
    .replace(/\{y\}/g, String(tms ? flipped : t.y))
    .replace(/\{-y\}/g, String(flipped))
    .replace(/\{r\}/g, dpr === 'dpr2' ? '@2x' : '');
}

// A WMS address: the server's own address, the parameters WMS is asked with, and the box of ground the tile covers.
function checkWms(where, p, t, url) {
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, p.url.split('?')[0], where + ': the server address');
  const geo = p.crs === 'EPSG:4326', v13 = p.version === '1.3.0';
  const nw = tileCornerLL(t.x, t.y, t.z), se = tileCornerLL(t.x + 1, t.y + 1, t.z);
  const a = geo ? { x: nw.lng, y: se.lat } : mercator({ lat: se.lat, lng: nw.lng });
  const b = geo ? { x: se.lng, y: nw.lat } : mercator({ lat: nw.lat, lng: se.lng });
  // 1.3.0 in lat/long sends latitude first (the axis order of EPSG:4326); everything else sends x first
  const want = geo && v13 ? [a.y, a.x, b.y, b.x] : [a.x, a.y, b.x, b.y];
  const got = u.searchParams.get('bbox').split(',').map(Number);
  const tolerance = geo ? 1e-9 : 1e-5;
  assert.equal(got.length, 4, where + ': the box has four corners');
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < tolerance, `${where}: the box, corner ${i}: ${v} is not ${want[i]}`));

  const params = { service: 'WMS', request: 'GetMap', layers: p.layers, styles: p.styles || '', format: p.format, transparent: String(!!p.transparent), version: p.version, width: '256', height: '256' };
  params[v13 ? 'crs' : 'srs'] = geo ? 'EPSG:4326' : 'EPSG:3857';
  if (p.wmsParams && p.wmsParams.time) params.time = p.wmsParams.time;
  if (p.key) params.token = p.key; // this fixture's own key parameter, from the address it was given
  const sent = {};
  for (const [k, v] of u.searchParams) if (k !== 'bbox') sent[k] = v;
  assert.deepEqual(sent, params, where + ': the parameters WMS is asked with');
}

test('the pinned tile addresses are the ones plain slippy-map arithmetic gives, with no app code in the way', () => {
  const pinned = tilesJson('urls.json');
  assert.ok(pinned.dpr1 && pinned.dpr2, 'both pixel densities are pinned');
  assert.ok(Array.isArray(pinned._note) && pinned._note.length, 'and the file says what it is');
  let xyz = 0, wms = 0;
  for (const dpr of ['dpr1', 'dpr2']) {
    for (const key of Object.keys(pinned[dpr])) {
      const p = key.startsWith('custom:') ? PROVIDERS.find(q => 'custom:' + q.id === key) : null;
      assert.ok(p || BUILTIN[key], key + ' is a base map this test knows');
      const cases = pinned[dpr][key];
      assert.equal(cases.length, SPOTS.length, key + ' is pinned at every spot');
      cases.forEach((e, i) => {
        const where = `${dpr} ${key} at ${SPOTS[i].zoom}`;
        const maxZoom = p ? +p.maxZoom : BUILTIN[key].maxZoom, minZoom = p && +p.minZoom > 0 ? +p.minZoom : 0;
        assert.equal(e.zoom, SPOTS[i].zoom, where + ': the zoom asked for');
        assert.equal(e.zoomAt, Math.max(minZoom, Math.min(maxZoom, SPOTS[i].zoom)), where + ': the zoom the map is held to');
        // a 512 px provider's tiles are the 256 px grid one level up, addressed with that level
        const z = p && +p.tileSize === 512 ? e.zoomAt - 1 : e.zoomAt;
        const t = Object.assign(tileOf(SPOTS[i].lat, SPOTS[i].lng, z), { z });
        assert.deepEqual(e.tile, t, where + ': the tile the point falls in');
        if (p && p.type === 'wms') { assert.equal(e.urls.length, 1, where + ': one address'); checkWms(where, p, t, e.urls[0]); wms++; return; }
        let want;
        if (p && p.type === 'multi') { // each sublayer that covers this level, at its own address
          want = p.sublayers.filter(s => z >= s.minZoom && z <= s.maxZoom)
            .map(s => addressOf(s.url, t, subsOf(s.subdomains), 'dpr1', '', s.tms)); // (a blended tile is never asked for at @2x)
        } else {
          want = [addressOf(p ? p.url : BUILTIN[key].url, t, subsOf(p ? p.subdomains : 'abc'), dpr, p ? p.key : '', p && p.tms)];
        }
        assert.deepEqual(e.urls, want, where + ': the addresses');
        xyz += want.length;
      });
    }
  }
  // every base map, at every spot, at both pixel densities, and one more for the blended source's second layer
  assert.equal(xyz, 110, 'tile addresses worked out again');
  assert.equal(wms, 30, 'WMS addresses worked out again');
});
