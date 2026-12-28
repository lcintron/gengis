'use strict';
// A credential of an imported WMS map source (js/mapsources.js) stays on the device: no project that is written
// carries it. The real js/project.js, js/storage.js, js/desktopfiles.js and js/settings.js run in a sandbox. (The cloud
// copy: tests/cloudsync.test.js. The browser's own storage and files: tests/e2e/credentials.spec.js.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const plain = v => JSON.parse(JSON.stringify(v));

// A page with a map source of its own in use. desktop: what the desktop app's bridge is given to write.
function page(providers, desktop) {
  let ids = 0;
  const kept = {};
  const MB = {
    APP: { name: 'GenGIS', version: '0' }, state: { layers: [], svgLibrary: {}, dataLayers: {}, basemap: 'osm', projectId: 'p1', projectName: 'Mine' }, featureLayers: {},
    deepClone: v => JSON.parse(JSON.stringify(v)), uid: () => 'u' + (++ids), unitSystems: { metric: {} },
    basemaps: { osm: { name: 'OSM', url: 'https://tile.example.org/{z}/{x}/{y}.png' } }, builtinKeyGroups: {}, dataCatalog: [],
    defaultStyle: {}, defaultMeasureStyle: {}, currentStyle: {}, measureStyle: {},
    map: { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, setView() {} },
    features: { draft: () => null, rebuild: fn => fn() }, batch: fn => fn(), clearAll: () => { MB.state.layers = []; },
    createLayer: (name, o) => { MB.state.layers.push({ id: o && o.id, name }); }, getLayer: id => MB.state.layers.find(l => l.id === id),
    applyZOrder() {}, resetHistory() {}, on() {}, flushEdits() {}, toast: m => MB.toasts.push(m), toasts: [], storedItem: () => null, warned: [],
    emit() {}, setBasemap: key => { MB.state.basemap = key; },
    projects: { flush: async () => true, markFileBacked() {}, beforeOpen: async () => true, loadFailed() {}, fileBacked: true }
  };
  const ctx = { window: { MB, addEventListener: (what, fn) => { MB.closing = fn; } }, MB, console: { warn: (...a) => MB.warned.push(a.join(' ')), log() {}, error: (...a) => MB.warned.push(a.join(' ')) },
    localStorage: { getItem: k => kept[k] || null, setItem: (k, v) => { kept[k] = v; } }, setTimeout: () => 0, clearTimeout() {}, document: {} };
  if (desktop) ctx.window.gengisDesktop = desktop;
  vm.createContext(ctx);
  for (const f of ['settings', 'project', 'storage', 'desktopfiles']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'), ctx, { filename: 'js/' + f + '.js' });
  }
  MB.settings = { providers: providers || [], search: {}, keys: {} };
  if (providers && providers.length) MB.state.basemap = 'custom:' + providers[0].id;
  return MB;
}

const HARMLESS = { MAP: '/maps/a.map', TIME: '2026', transparent2: 'yes' };
const SOURCE = {
  id: 'w', key: 'SECRET', name: 'Ours', type: 'wms', url: 'https://me:SECRET@w.example.com/wms?map=a&api_key=SECRET', layers: 'a', styles: 'dark',
  version: '1.3.0', format: 'image/png', tileSize: 256, minZoom: 0, maxZoom: 19,
  wmsParams: Object.assign({ token: 'SECRET', API_KEY: 'SECRET', 'access%5Ftoken': 'SECRET', Password: 'SECRET' }, HARMLESS)
};
const WRITTEN = Object.assign(plain(SOURCE), { url: 'https://w.example.com/wms?map=a&api_key={key}', wmsParams: HARMLESS });
delete WRITTEN.key;

test('a project is written without the credentials of the WMS source it uses, and with everything else of it', () => {
  const MB = page([plain(SOURCE)]);
  const p = plain(MB.serializeProject());
  assert.ok(!JSON.stringify(p).includes('SECRET'), JSON.stringify(p.tileProviders));
  assert.deepEqual(p.tileProviders, [WRITTEN]);
  assert.deepEqual(plain(MB.settings.providers), [SOURCE], 'the source itself is as it was');
  assert.equal('tileProviders' in MB.serializeProject({ noView: true }), false, 'an undo step carries no source at all');
});

test('the saved file, the desktop app\'s own file, also as the window closes, and "Save as" are written without them', async () => {
  const written = [];
  const MB = page([plain(SOURCE)], {
    write: async (id, name, text) => { written.push(text); return { file: 'a.gengis' }; },
    saveAs: async (id, name, text) => { written.push(text); return { file: 'b.gengis' }; },
    writeSync: (id, name, text) => { written.push(text); }, onFlush() {}, folder: async () => null, fileOf: async () => null
  });
  MB.closing(); // (the window closes before anything was written)
  await MB.desktopFiles.write();
  await MB.desktopFiles.saveAs();
  MB.desktopFiles.available = false; // (a browser with no file pickers, or the phone: a download)
  MB.PROJECT_EXT = '.gengis';
  MB.download = async (name, text) => { written.push(text); return true; };
  await MB.saveToFile();
  assert.equal(written.length, 4);
  for (const text of written) {
    assert.ok(!text.includes('SECRET'));
    assert.deepEqual(JSON.parse(text).tileProviders, [WRITTEN]);
  }
  assert.ok(!MB.toasts.concat(MB.warned).join(' ').includes('SECRET'));
});

test('opened again on this device, the project goes on using the source with its credentials', () => {
  const MB = page([plain(SOURCE)]);
  const p = plain(MB.serializeProject());
  MB.state.basemap = 'osm';
  MB.loadProject(p);
  assert.equal(MB.state.basemap, 'custom:w');
  assert.deepEqual(plain(MB.settings.providers), [SOURCE], 'no second source, and the one there is whole');
  assert.deepEqual(MB.warned, []);
});

test('on another device the project brings the source without them', () => {
  const MB = page();
  MB.loadProject(plain(page([plain(SOURCE)]).serializeProject()));
  assert.equal(MB.state.basemap, 'custom:w');
  assert.deepEqual(plain(MB.settings.providers), [WRITTEN]);
});

test('a file of an earlier version that still carries one opens with it, and is not written with it again', () => {
  const MB = page();
  const old = Object.assign(plain(page([plain(SOURCE)]).serializeProject()), { tileProviders: [Object.assign(plain(WRITTEN), { wmsParams: SOURCE.wmsParams })] });
  MB.loadProject(plain(old));
  assert.equal(MB.getProvider('w').wmsParams.token, 'SECRET', 'its map is asked for as before');
  assert.ok(!JSON.stringify(MB.serializeProject()).includes('SECRET'));

  // the stored copy itself, on its way out as it stands
  assert.deepEqual(plain(MB.withoutCredentials(old)).tileProviders, [WRITTEN]);
  assert.equal(old.tileProviders[0].wmsParams.token, 'SECRET', 'and it is left as it was');
  for (const odd of [null, {}, { tileProviders: 'x' }, { tileProviders: [null, 1] }]) assert.deepEqual(plain(MB.withoutCredentials(odd)), odd);
});

test('two sources told apart only by who asks: the project opens with the one it was saved with', () => {
  const of = (id, user) => ({ id, name: id, type: 'wms', url: 'https://w.example.com/wms?user=' + user, layers: 'a', format: 'image/png', tileSize: 256 });
  const MB = page([of('one', 'ann'), of('two', 'bob')]);
  MB.state.basemap = 'custom:two';
  const p = plain(MB.serializeProject());
  MB.state.basemap = 'osm';
  MB.loadProject(p);
  assert.equal(MB.state.basemap, 'custom:two');
  assert.equal(MB.settings.providers.length, 2);
});
