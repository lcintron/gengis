'use strict';
// The hooks the app keeps for TAK (js/cot.js, js/tak.js): where a dropped file goes, the export menu's item, and the
// places where the rest of the app asks the two modules for something. Every hook is guarded, so the app runs
// exactly as before while a module has nothing in it yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const tick = () => new Promise(r => setTimeout(r, 0));

// js/ui.js in a sandbox: the drop router is the one function of it this test calls, so the page around it is only as
// large as loading the file needs (an element here and there, no layout).
function load(extra) {
  const MB = Object.assign({
    isSvgFile: f => /\.svg$/i.test(f.name),
    isRasterFile: f => /\.(png|jpe?g)$/i.test(f.name),
    isProjectFileName: n => /\.gengis$/i.test(n),
    addImageFiles: () => Promise.resolve([]),
    openFile: () => {},
    tools: { set: () => {} },
    svgPlace: {},
    on: () => {}
  }, extra || {});
  const el = () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, addEventListener() {}, appendChild() {}, setAttribute() {} });
  const doc = { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: el, body: el(), head: el() };
  const ctx = {
    window: { MB, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: doc, navigator: {}, console, Date, Math, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    MutationObserver: class { observe() {} disconnect() {} }
  };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/ui.js']) vm.runInContext(read(f), ctx, { filename: f });
  return MB;
}

// What each reader was handed, by file name.
function readers(MB, cot) {
  const got = { imports: [], zips: [], maps: [], cot: [] };
  const names = files => files.map(f => f.name);
  MB.imports = {
    isImportFile: f => ['kml', 'kmz', 'shp'].includes(f.name.split('.').pop().toLowerCase()),
    openFiles: files => { got.imports.push(...names(files)); },
    sortZips: files => { got.zips.push(...names(files)); return Promise.resolve({ geo: files.filter(f => /shape/.test(f.name)), other: files.filter(f => !/shape/.test(f.name)) }); }
  };
  MB.mapSources = { isMapSourceFile: f => /\.(xml|zip)$/i.test(f.name), importFiles: files => { got.maps.push(...names(files)); } };
  MB.cot = cot === null ? undefined : Object.assign({ openFiles: files => { got.cot.push(...names(files)); return Promise.resolve(files.length); } }, cot || {});
  return got;
}
const file = name => ({ name });
// A .zip whose name says "pkg" is a TAK data package (the real sorter reads MANIFEST/manifest.xml out of it).
const sortPackages = files => Promise.resolve({ tak: files.filter(f => /pkg/.test(f.name)), rest: files.filter(f => !/pkg/.test(f.name)) });

test('a dropped .cot goes to the TAK reader and to no other', async () => {
  const MB = load(), got = readers(MB, { sortPackages });
  MB.ui.openDroppedFiles([file('contacts.cot')]);
  await tick();
  assert.deepEqual(got.cot, ['contacts.cot']);
  assert.deepEqual([got.imports, got.zips, got.maps], [[], [], []]);
});

test('a dropped data package goes to the TAK reader, and every other zip stays on the path it had', async () => {
  const MB = load(), got = readers(MB, { sortPackages });
  MB.ui.openDroppedFiles([file('mission-pkg.zip'), file('shapes-shape.zip'), file('sources.zip')]);
  await tick();
  assert.deepEqual(got.cot, ['mission-pkg.zip']);
  assert.deepEqual(got.zips, ['shapes-shape.zip', 'sources.zip'], 'the rest is sorted by the file imports as before');
  assert.deepEqual(got.imports, ['shapes-shape.zip'], 'the zipped shapefile becomes a layer');
  assert.deepEqual(got.maps, ['sources.zip'], 'and a zip of map sources is still offered as map sources');
});

test('a mixed drop: each file to its own reader', async () => {
  const MB = load(), got = readers(MB, { sortPackages });
  MB.ui.openDroppedFiles([file('event.cot'), file('mission-pkg.zip'), file('shapes-shape.zip'), file('route.kml')]);
  await tick();
  assert.deepEqual(got.cot, ['event.cot', 'mission-pkg.zip']);
  assert.deepEqual(got.imports, ['route.kml', 'shapes-shape.zip']);
});

test('a zip the TAK reader cannot sort still reaches the reader it reached before', async () => {
  const MB = load(), got = readers(MB, { sortPackages: () => Promise.reject(new Error('unreadable')) });
  MB.ui.openDroppedFiles([file('shapes-shape.zip'), file('sources.zip')]);
  await tick();
  assert.deepEqual(got.cot, []);
  assert.deepEqual(got.zips, ['shapes-shape.zip', 'sources.zip'], 'nothing is dropped on the floor');
  assert.deepEqual(got.imports, ['shapes-shape.zip']);
  assert.deepEqual(got.maps, ['sources.zip']);
});

test('events and packages dropped together are one import, not two', async () => {
  // Both are TAK files: one call makes one layer and one step to undo, as js/fileimports.js does with the ones it
  // hands over. Which zips are packages is only known a moment later, so the events wait for that answer.
  const MB = load(), got = readers(MB, { sortPackages });
  const calls = [];
  MB.cot.openFiles = files => { calls.push(files.map(f => f.name)); return Promise.resolve(files.length); };
  MB.ui.openDroppedFiles([file('event.cot'), file('mission-pkg.zip'), file('shapes-shape.zip'), file('second.cot')]);
  await tick();
  assert.deepEqual(calls, [['event.cot', 'second.cot', 'mission-pkg.zip']], 'one import of all of them');
  assert.deepEqual(got.imports, ['shapes-shape.zip'], 'and the zipped shapefile still goes its own way');
  // without a zip in the drop the events go at once, as they did
  const MB2 = load(), got2 = readers(MB2, { sortPackages });
  MB2.ui.openDroppedFiles([file('event.cot')]);
  assert.deepEqual(got2.cot, ['event.cot'], 'nothing waits for a sorting there is nothing to sort');
});

test('a TAK reader that throws where it should answer loses no dropped file either', async () => {
  const MB = load(), got = readers(MB, { sortPackages: () => { throw new Error('unreadable'); } });
  MB.ui.openDroppedFiles([file('shapes-shape.zip'), file('sources.zip'), file('plan.kml')]);
  await tick();
  assert.deepEqual(got.cot, []);
  assert.deepEqual(got.zips, ['shapes-shape.zip', 'sources.zip'], 'the zips go the way they went before TAK');
  assert.deepEqual(got.imports, ['plan.kml', 'shapes-shape.zip'], 'and the drop goes on: nothing after the zips is lost');
  assert.deepEqual(got.maps, ['sources.zip']);
});

test('an answer that does not hold every file handed to it is no sorting at all', async () => {
  // A reader that drops one, names one twice, or answers with nothing: in each case nobody knows what was left
  // out, so every dropped zip goes on as it did before.
  const answers = [
    files => Promise.resolve({ tak: [files[0]], rest: [] }),                  // one of them simply gone
    files => Promise.resolve({ tak: [files[0]], rest: [files[0]] }),          // the same one twice, the other lost
    () => Promise.resolve({ tak: [], rest: [] }),
    () => Promise.resolve({}),
    () => Promise.resolve(null),
    () => Promise.resolve({ tak: 'all of them', rest: 'none' })
  ];
  for (const sortPackages of answers) {
    const MB = load(), got = readers(MB, { sortPackages });
    MB.ui.openDroppedFiles([file('shapes-shape.zip'), file('sources.zip')]);
    await tick();
    assert.deepEqual(got.cot, [], 'nothing is imported as TAK on half an answer');
    assert.deepEqual(got.zips, ['shapes-shape.zip', 'sources.zip']);
    assert.deepEqual(got.imports, ['shapes-shape.zip']);
    assert.deepEqual(got.maps, ['sources.zip']);
  }
});

test('without the TAK reader nothing about a drop changes', async () => {
  const MB = load(), got = readers(MB, null); // MB.cot has nothing in it yet
  MB.ui.openDroppedFiles([file('shapes-shape.zip'), file('sources.zip'), file('event.cot')]);
  await tick();
  assert.deepEqual(got.zips, ['shapes-shape.zip', 'sources.zip']);
  assert.deepEqual(got.imports, ['shapes-shape.zip']);
  assert.deepEqual(got.maps, ['sources.zip']);
  assert.deepEqual(got.cot, [], 'and the .cot waits for the reader rather than going to the wrong one');
});

test('the export menu asks js/cot.js for a data package, and does nothing while it cannot make one', () => {
  const html = read('index.html');
  const btn = (html.match(/<button data-act="takpkg">[\s\S]*?<\/button>/) || [])[0];
  assert.ok(btn, 'the Project menu has an "Export TAK data package" item');
  assert.match(btn, /<svg class="mi"/, 'with an icon, as every other item has');
  assert.match(btn, /<span>Export TAK data package<\/span>/);
  assert.match(read('js/ui.js'), /case 'takpkg': if \(MB\.cot && MB\.cot\.exportPackage\) MB\.cot\.exportPackage\(\); break;/);
  const MB = load();
  assert.doesNotThrow(() => MB.ui.menuAction('takpkg'), 'a click while js/cot.js is empty does nothing');
});

test('both new scripts are in the page and in the service worker\'s shell', () => {
  const html = read('index.html'), sw = read('sw.js');
  for (const f of ['js/cot.js', 'js/tak.js']) {
    assert.ok(html.includes(`<script src="${f}"></script>`), 'index.html loads ' + f);
    assert.ok(sw.includes(`'./${f}'`), 'the shell keeps ' + f);
  }
});

test('every hook into js/tak.js checks that it is there first', () => {
  assert.match(read('js/app.js'), /if \(MB\.tak && MB\.tak\.init\) MB\.tak\.init\(\);/);
  const dl = read('js/datalayers.js');
  assert.match(dl, /\(MB\.tak && MB\.tak\.enabledCount \? MB\.tak\.enabledCount\(\) : 0\)/, 'the count of what is on');
  assert.match(dl, /const takHtml = MB\.tak && MB\.tak\.panelHtml \? MB\.tak\.panelHtml\(q, ui\.filter\) : '';/, 'its block in the Data panel');
  assert.match(dl, /!mavHtml && !takHtml &&/, 'and an empty block still reads "No datasets match"');
  assert.match(dl, /if \(MB\.tak && MB\.tak\.bindPanel\) MB\.tak\.bindPanel\(panel\);/);
  assert.match(read('js/ui.js'), /if \(MB\.tak && MB\.tak\.propsNode\)/, 'the row in Properties');
  assert.match(read('js/contextmenu.js'), /if \(MB\.tak && MB\.tak\.menuItems\) items\.push\(\.\.\.MB\.tak\.menuItems\(layer\)\);/);
});

test('a locked object can still be sent to TAK: its row stays usable', () => {
  // Locking an object disables every field and button of its properties but the ones that change nothing. Sending it
  // to TAK (and taking it off the server again) changes nothing about the object, so [data-tak] is on that list.
  const kept = (read('js/ui.js').match(/if \(!el\.matches\('([^']+)'\)\) el\.disabled = true;/) || [])[1];
  assert.ok(kept, 'lockProps names what stays enabled');
  assert.ok(kept.split(',').map(s => s.trim()).includes('[data-tak]'), 'including the TAK row: ' + kept);
});
