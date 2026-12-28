'use strict';
// What this build cannot do yet (js/mapkit/pending.js), and the promise that goes with it: nothing half-works.
//
// TEMPORARY, with the file it tests. While the map engine is being replaced there are parts of the app that are not
// ported; this is the one place in the running app that says which, and the interface asks it before it lets a tool
// or a panel be used. What has to hold until the port is complete:
//   - every unported area is named, with a sentence the interface can show on a control it has had to switch off;
//   - every temporary stand-in is written down, so none is forgotten when its area lands;
//   - cloud sync is off while anything is on the list: a build with gaps must never write a project to an account
//     that released installs share, because it would be written back without what this build could not read;
//   - the app's list and the browser suite's list (tests/e2e/pending.js) name the same areas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The kit as the page loads it, which is where the list and the stand-ins live.
function loadKit() {
  const doc = makeDocument(['map']);
  const win = makeWindow(doc);
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise, Error, URL }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
    'js/mapkit/map.js', 'js/mapkit/basemap.js', 'js/mapkit/pending.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  return ctx.window;
}

test('every unported area is named, with the sentence the interface shows on a control it has switched off', () => {
  const MB = loadKit().MB;
  const areas = MB.pending.list();
  assert.ok(areas.length, 'the port still owes something, or this file and the lists would be gone');
  for (const area of areas) {
    assert.match(area, /^[a-z]+$/, 'an area is one plain word: ' + area);
    const why = MB.pending.why(area);
    assert.ok(why.length > 20, area + ': a sentence, not a word');
    assert.match(why, /^[A-Z]/, area + ': it reads as a sentence to the user');
    assert.equal(/leaflet|maplibre|L\.|MB\./i.test(why), false, area + ': and it names no library and no code');
  }
  assert.equal(MB.pending.has('view'), false, 'the view is ported: the map, the camera and its furniture');
  assert.equal(MB.pending.count(), areas.length);
  // a name nothing claims is not an unported area, however it is written
  for (const nonsense of ['constructor', '__proto__', 'toString', 'nosucharea', '']) {
    assert.equal(MB.pending.has(nonsense), false, nonsense + ' is no area');
    assert.equal(MB.pending.why(nonsense), '');
  }
});

test('the app\'s areas and the browser suite\'s are the same vocabulary', () => {
  const MB = loadKit().MB;
  const suite = require('./e2e/pending.js');
  for (const area of MB.pending.list()) {
    assert.ok(suite.AREAS.includes(area), `js/mapkit/pending.js names "${area}", which tests/e2e/pending.js does not`);
  }
  // the other way round is the lint in tests/parity.test.js, which reads the entries: an area with cases still
  // listed must be one the app itself refuses
});

test('cloud sync is off while anything is on the list, and the cloud panel says so', () => {
  const MB = loadKit().MB;
  assert.equal(MB.pending.syncAllowed(), false, 'a build with gaps sends nothing to an account');
  // start-up asks before it starts the sync at all
  assert.match(read('js/app.js'), /MB\.pending\.syncAllowed\(\) && MB\.cloud\.init\(\)/);
  // and the panel says why, with no account offered to connect while it is off
  const ui = read('js/cloudui.js');
  assert.match(ui, /const syncOff = !!\(MB\.pending && !MB\.pending\.syncAllowed\(\)\);/);
  assert.match(ui, /Cloud sync is switched off in this build/);
  assert.match(ui, /\(syncOff \? \[\] : offered\)\.forEach/, 'no account can be connected while it is off');
});

test('every temporary stand-in is written down, so none is forgotten when its area lands', () => {
  const win = loadKit(), MB = win.MB;
  const named = MB.pending.STAND_INS.map(s => s[0]).join(' | ');
  for (const [what, why] of MB.pending.STAND_INS) {
    assert.ok(what && why, 'each stand-in says what it is and what takes it away');
    assert.match(why, /[a-z]/, what + ': a reason in words');
  }
  // and each one really is there
  assert.equal(win.L, MB.kit, 'the app\'s L is the kit');
  assert.ok(/window\.L = MB\.kit/.test(named) || /window\.L = kit/.test(named) || named.includes('window.L'), 'the alias is listed: ' + named);
  for (const name of ['canvas', 'svg', 'TileLayer', 'tileLayer', 'CRS']) {
    assert.ok(win.L[name], 'L.' + name + ' stands in');
  }
  assert.ok(named.includes('MB.map.pm'), 'the drawing plugin\'s stand-in is listed');
  assert.ok(named.includes('L.CRS.EPSG4326'), 'and the projection marker');
});

test('the drawing plugin\'s stand-in takes every call js/tools.js makes, and enables nothing', () => {
  const win = loadKit();
  const pm = win.MB.kit.pmStandIn();
  // The calls js/tools.js makes on every tool change, the switch to Select at start-up among them.
  pm.disableDraw();
  pm.setGlobalOptions({ snappable: true, markerEditable: false });
  pm.setPathOptions({ color: '#fff' });
  pm.enableDraw('Polygon', {});
  assert.deepEqual(JSON.parse(JSON.stringify(pm.getGlobalOptions())), { snappable: true, markerEditable: false },
    'what it was told, kept');
  for (const shape of ['Marker', 'Text', 'Line', 'Polygon', 'Rectangle', 'Circle']) {
    assert.ok(pm.Draw[shape], 'a draw mode for ' + shape);
    pm.Draw[shape].setOptions({ continueDrawing: true });
    assert.equal(pm.Draw[shape].enabled(), false, shape + ' is never armed');
  }
  assert.equal(pm.globalDrawModeEnabled(), false);
  assert.equal(pm.globalEditModeEnabled(), false, 'nothing is in edit mode, so no right-click can remove a marker');
  assert.equal(pm.globalDragModeEnabled(), false);
  assert.deepEqual(JSON.parse(JSON.stringify(pm.getGeomanLayers())), []);
  // the map really has one (js/mapkit/pending.js hands it over at the end of every constructor)
  assert.match(read('js/mapkit/pending.js'), /addInitHook\(function \(\) \{ this\.pm = kit\.pmStandIn\(\); \}\)/);
});

test('the tools and panels of an unported area are switched off, with the reason on each', () => {
  const ui = read('js/ui.js');
  const table = (ui.match(/const PENDING_UI = \[([\s\S]*?)\n  \];/) || [])[1];
  assert.ok(table, 'js/ui.js says which control belongs to which area');
  const areas = [...table.matchAll(/\['([a-z]+)',/g)].map(m => m[1]);
  assert.ok(areas.length, 'the areas it switches off');
  // every tool the toolbar has, bar the ones this build can do, is named by one of those areas
  const html = read('index.html');
  const tools = [...html.matchAll(/<button data-tool="([\w-]+)"/g)].map(m => m[1]);
  const off = new Set([...table.matchAll(/\[data-tool="([\w-]+)"\]/g)].map(m => m[1]));
  const left = tools.filter(t => !off.has(t));
  assert.deepEqual(left, ['select', 'move', 'scale', 'marker', 'line', 'polygon', 'rectangle', 'circle', 'svg', 'annotate', 'measure-distance', 'measure-area'],
    'the tools this build offers, in the toolbar\'s own order: ' + left.join(', '));
  // and the switching-off really happens, after the menus and the panels are built
  assert.match(ui, /function applyPending\(\) \{[\s\S]*?el\.disabled = true;\s*\n\s*el\.title = why;/,
    'each control is disabled and says why');
  assert.match(ui, /MB\.ui\.renderSettings\(\);\s*\n\s*applyPending\(\);/, 'after the panels are there');
});

/* ---------------------------------------------------------------- the gate every route goes through */

// The table and the gate out of js/ui.js, run here as the page runs them, over the app's own list of areas: the
// test drives the real code and the real sentences, not a copy of either. ($$ is only applyPending's, which is
// about the page and is checked above.)
function loadGate() {
  const src = read('js/ui.js');
  const from = src.indexOf('const PENDING_UI = [');
  const to = src.indexOf('MB.refusePending = refusePending;');
  assert.ok(from > 0 && to > from, 'js/ui.js keeps the table and the gate together');
  const MB = loadKit().MB;
  const said = [];
  MB.toast = m => said.push(m);
  const ctx = vm.createContext({ MB, $$: () => [], Object, Map, String });
  vm.runInContext(src.slice(from, to) + 'MB.refusePending = refusePending; globalThis.table = PENDING_UI;',
    ctx, { filename: 'js/ui.js (the table and the gate)' });
  return { MB, said, table: ctx.table };
}

test('every control on the table is refused with its own area\'s reason, and no other tool is', () => {
  const { MB, said, table } = loadGate();
  // Read off the table itself, so this has less to say with every tool that lands and never has to be edited for it.
  const areaOf = sel => (table.find(([area, sels]) => MB.pending.has(area) && sels.some(s => s.includes(sel))) || [])[0];
  const tools = [...read('index.html').matchAll(/<button data-tool="([\w-]+)"/g)].map(m => m[1]);
  assert.ok(tools.includes('select') && tools.length > 5, 'the toolbar was read');
  for (const t of tools) {
    const area = areaOf(`[data-tool="${t}"]`), why = area ? MB.pending.why(area) : '';
    assert.equal(MB.pendingWhy('tool', t), why, t + ': the reason is its area\'s own, or none');
    assert.equal(MB.refusePending('tool', t), !!area, t + ': refused exactly while it is on the table');
    assert.deepEqual(said.splice(0), area ? [why] : [], t + ': and the reason is said out loud');
  }
  assert.equal(MB.pendingWhy('tool', 'select'), '', 'Select is always there');
  // The preset shapes (armed from their own button, whatever preset it holds), the icon picker's dialog, the
  // panels, and the Export menu item.
  const reason = sel => { const a = areaOf(sel); return a ? MB.pending.why(a) : ''; };
  assert.equal(MB.pendingWhy('tool', 'shape'), reason('#shapeBtn'), 'the preset shapes');
  assert.equal(MB.pendingWhy('sel', '#iconBtn'), reason('#iconBtn'), 'the icon picker');
  for (const t of ['places', 'data', 'svg']) assert.equal(MB.pendingWhy('tab', t), reason(`[data-tab="${t}"]`), t);
  assert.equal(MB.pendingWhy('sel', '[data-act="export"]'), reason('[data-act="export"]'));
  // A name no control is named by is no route, however it is written.
  for (const n of ['constructor', '__proto__', 'toString', 'nosuchtool', '']) {
    assert.equal(MB.pendingWhy('tool', n), '', n + ' is no tool');
    assert.equal(MB.pendingWhy('tab', n), '', n + ' is no panel');
  }
});

test('a tool switched back on in the table is open on every route at once, and an area that lands clears its own', () => {
  const { MB, table } = loadGate();
  // Two areas made up for this, so that it says the same whatever is still owed.
  MB.pending.AREAS.one = 'One is not here yet';
  MB.pending.AREAS.two = 'Two is not here yet';
  table.push(['one', ['#toolbar [data-tool="aa"]', '#toolbar [data-tool="bb"]', '.tabs button[data-tab="cc"]', '#dd']],
    ['two', ['#toolbar [data-tool="ee"]']]);
  assert.equal(MB.pendingWhy('tool', 'aa'), 'One is not here yet');
  // The tools of an area are switched on one at a time: one selector off the table, and that tool is refused
  // nowhere - while the rest of its area still is.
  table.find(row => row[0] === 'one')[1].shift();
  assert.equal(MB.pendingWhy('tool', 'aa'), '', 'the tool is open');
  assert.equal(MB.refusePending('tool', 'aa'), false);
  assert.ok(MB.pendingWhy('tool', 'bb'), 'and the rest of its area is still refused');
  // And a whole area landing opens every route of that area, and touches no other.
  delete MB.pending.AREAS.one;
  assert.equal(MB.pendingWhy('tool', 'bb'), '', 'a tool is open with its area');
  assert.equal(MB.pendingWhy('tab', 'cc'), '', 'and so is its panel');
  assert.equal(MB.pendingWhy('sel', '#dd'), '', 'and a control of its own');
  assert.equal(MB.pendingWhy('tool', 'ee'), 'Two is not here yet', 'the areas still owed are untouched');
});

test('every route to a tool asks the gate: the keys, the map menu, the icon picker, a dropped file, ?poi= and MB.tools.set', () => {
  // MB.tools.set is the way in for the toolbar, the panels and every tool a module arms itself, so the gate sits in
  // its first line - before a draw mode is disarmed or a selection let go.
  assert.match(read('js/tools.js'),
    /set\(name\) \{\n\s*if \(MB\.refusePending && MB\.refusePending\('tool', name\)\) return;/,
    'js/tools.js refuses before it changes anything');
  const ui = read('js/ui.js');
  assert.match(ui, /if \(tool && refusePending\('tool', tool\)\) \{ e\.preventDefault\(\); return; \}/,
    'the letter keys ask before the rectangle\'s mode or the polygon\'s preset is stepped');
  assert.match(ui, /MB\.on\('poi-request', term => \{ if \(refusePending\('tab', 'places'\)\) return;/,
    '?poi= does not open a panel that is switched off');
  assert.match(ui, /const dataWhy = pendingWhy\('tab', 'data'\), imageWhy = pendingWhy\('tool', 'svg'\);/,
    'a dropped file is answered with the reason of its area');
  assert.match(read('js/icons.js'), /open\(\) \{\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(MB\.refusePending && MB\.refusePending\('sel', '#iconBtn'\)\) return;/,
    'the icon picker refuses before it opens its dialog');
  assert.match(read('js/contextmenu.js'), /MB\.pendingWhy\('tool', tool\)/, 'and the map menu asks too');
});

test('the map\'s right-click menu shows the items of an unported area disabled, with the reason as their title', () => {
  const { MB } = loadGate();
  // js/contextmenu.js as the page loads it, with the gate above it and the menu itself captured rather than drawn.
  const ctx = vm.createContext({ window: { MB }, MB, Math, Object, JSON, console, navigator: {},
    document: { addEventListener() {} } });
  MB.escapeHtml = s => String(s);
  MB.state = { svgLibrary: {} };
  MB.formatLatLng = () => '40.00000, -100.00000';
  vm.runInContext(read('js/contextmenu.js'), ctx, { filename: 'js/contextmenu.js' });
  let items = null;
  MB.contextMenu.show = (x, y, list) => { items = list; };
  MB.menus.map({ latlng: { lat: 40, lng: -100 }, originalEvent: { clientX: 10, clientY: 20 } });
  const find = label => items.find(it => it.label === label);
  for (const [label, tool] of [['Add marker here', 'marker'], ['Add text here', 'text'],
    ['Place image here', 'svg'], ['Measure from here', 'measure-distance']]) {
    const why = MB.pendingWhy('tool', tool);
    const it = find(label);
    assert.ok(it, label + ' is in the menu');
    if (!why) { assert.equal(it.title, undefined, label + ' has landed: nothing to explain'); continue; }
    assert.equal(it.disabled, true, label + ' is switched off');
    assert.equal(it.title, why, label + ' says why');
  }
  // and what the map itself can do is untouched
  for (const label of ['Copy coordinates', 'Center map here', 'Zoom in here', "What's here?"]) {
    const it = find(label);
    assert.ok(it, label + ' is in the menu');
    assert.ok(!it.disabled, label + ' is offered');
    assert.equal(it.title, undefined, label + ' has nothing to explain');
  }
  // the title is written into the menu as an attribute, escaped like every other piece of text in it
  assert.match(read('js/contextmenu.js'), /\$\{it\.title \? ` title="\$\{esc\(it\.title\)\}"` : ''\}/);
});

test('the lists and their stand-ins are all marked as temporary, so none of them can be left behind', () => {
  // Three files hold the port's gaps, and all three are deleted together when it is complete. Each says so in its
  // own first lines, which is where a reader looks, and tests/parity.test.js holds them to each other until then.
  for (const f of ['js/mapkit/pending.js', 'tests/e2e/pending.js']) {
    assert.match(read(f).slice(0, 2000), /TEMPORARY|only shrink|deleted/i, f + ' says it is temporary');
  }
  assert.match(read('js/mapkit/pending.js'), /tests\/e2e\/pending\.js/, 'and names the other list');
  assert.match(read('js/testhooks.js'), /not ported: ' \+ area/, 'a hook of an unported area refuses, and says which');
});
