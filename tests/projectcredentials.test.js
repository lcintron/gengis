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
    map: { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, setView() {} }, chosenZoom: () => 5,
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

// A source of the kind these come as, told from the others by its address.
const source = (id, query, more) => Object.assign({ id, name: id, type: 'wms', url: 'https://w.example.com/wms?' + query, layers: 'a', format: 'image/png', tileSize: 256 }, more);
const saved = (def, tiles) => ({ format: 'gengis-project', schema: 2, id: 'p2', name: 'Theirs', basemap: Object.assign(plain(def), { tiles: tiles || def.url, options: {} }), tileProviders: [def] });
// The source in use once a project is open on a device with these.
function opens(providers, project) {
  const MB = page(plain(providers));
  MB.state.basemap = 'osm';
  MB.loadProject(plain(project));
  return { MB, used: MB.getProvider(MB.state.basemap.slice(7)), count: MB.settings.providers.length };
}

test('every address in a project is cleaned, in a save and in a copy an earlier version stored alike', () => {
  const bad = at => 'https://' + at + '.example.com/a?map=x&authkey=SECRET&ticket=SECRET', good = at => 'https://' + at + '.example.com/a?map=x&authkey={key}&ticket={key}';
  const every = url => ({
    basemap: { name: 'Mine', tiles: url('t'), options: {}, type: 'multi' },
    tileProviders: [{ id: 'm', name: 'Mine', type: 'multi', url: url('t'), sublayers: [{ url: url('t') }, { url: url('u') }] }],
    dataSources: [{ uri: url('d'), name: 'Pads', enabled: true, hidden: [], custom: true }],
    customDataSources: [{ id: 'c', name: 'Pads', url: url('d') }],
    liveTraffic: { sources: [{ kind: 'receiver', uri: url('rx'), enabled: true, refreshSeconds: 1 }, { uri: 'https://adsb.fi', enabled: false, refreshSeconds: 5 }], hiddenTypes: [], labels: true, ground: true },
    vesselTraffic: { sources: [{ kind: 'receiver', uri: url('sea'), enabled: true, refreshSeconds: 1 }], hiddenTypes: [], labels: true, stationary: true },
    drones: { connection: 'ws', uri: url('dr'), enabled: true, labels: true, trails: true }
  });
  const stored = Object.assign({ format: 'gengis-project', schema: 2, id: 'p1', name: 'Mine', features: [{ id: 'f', name: 'token=mine' }] }, every(bad));
  const before = plain(stored), MB = page();
  assert.deepEqual(plain(MB.withoutCredentials(stored)), Object.assign(plain(stored), every(good)));
  assert.deepEqual(stored, before, 'the stored copy is as it was');

  // the same places, filled by the app itself
  const d = before.customDataSources[0], live = (id, uri) => ({ sources: [{ id, kind: 'receiver' }], srcConf: () => ({ url: uri, on: true, interval: 1 }), conf: () => ({ off: [], labels: true, ground: true, stationary: true }) });
  const own = page(before.tileProviders);
  own.settings.dataServices = [d];
  own.state.dataLayers = { 'custom:c': { on: true, off: [] } };
  own.adsb = live('rx', bad('rx')); own.ais = live('sea', bad('sea'));
  own.mavlink = { conf: () => ({ kind: 'ws', url: bad('dr'), on: true, labels: true, trails: true }) };
  const p = plain(own.serializeProject()), want = every(good);
  for (const k of ['dataSources', 'customDataSources', 'tileProviders', 'drones', 'vesselTraffic']) assert.deepEqual(p[k], want[k], k);
  assert.equal(p.basemap.tiles, good('t'));
  assert.equal(p.liveTraffic.sources[0].uri, good('rx'));
  assert.ok(!JSON.stringify([p, own.serializeProject({ noView: true })]).includes('SECRET'));
  assert.equal(own.settings.dataServices[0].url, d.url, 'and the device keeps its own');
});

test('a file of an earlier version opens with the address as it stands in it, and no save writes that', () => {
  for (const q of ['authkey=SECRET', 'map=a&ticket=SECRET', 'token=SECRET']) {
    const { MB, used } = opens([], saved(source('w', q)));
    assert.equal(used.url, 'https://w.example.com/wms?' + q);
    assert.ok(!JSON.stringify(MB.serializeProject()).includes('SECRET'));
  }
  const blended = { id: 'm', name: 'm', type: 'multi', url: 'https://a.example.com/{z}/{x}/{y}?authkey=SECRET', sublayers: [{ url: 'https://a.example.com/{z}/{x}/{y}?authkey=SECRET' }, { url: 'https://b.example.com/{z}/{x}/{y}?ticket=SECRET' }] };
  assert.deepEqual(plain(opens([], saved(blended)).used.sublayers), blended.sublayers);
  const data = Object.assign(saved(source('w', 'map=a')), { customDataSources: [{ id: 'c', name: 'Pads', url: 'https://d.example.com/FeatureServer/0?authkey=SECRET' }] });
  assert.equal(opens([], data).MB.settings.dataServices[0].url, 'https://d.example.com/FeatureServer/0?authkey=SECRET');

  // a file never brings a key field, nor a name and password the browser would refuse the address for
  const { used } = opens([], saved(source('w', 'map=a', { key: 'PLANTED', url: ' https://me:pw@w.example.com/wms?map=a ' })));
  assert.equal(used.url, 'https://w.example.com/wms?map=a');
  assert.equal('key' in used, false);
});

test('of sources that read the same, a project opens with the very address, then the one it was saved with, then the first', () => {
  const one = source('one', 'ticket=1'), two = source('two', 'ticket=2'), three = source('three', 'ticket=3');
  const as = (id, q) => saved(source(id, q || 'ticket={key}'));
  assert.equal(opens([one, two, three], as('one', 'ticket=2')).used.id, 'two', 'the address before the id');
  assert.equal(opens([one, two, three], as('two')).used.id, 'two', 'the id');
  assert.equal(opens([one, two, three], as('elsewhere')).used.id, 'one', 'the first');
  assert.equal(opens([one, two], as('elsewhere')).count, 2, 'and none is added');

  // a cleaned address reads like that of a source with its key in a field: there the id says which
  const field = source('field', 'key={key}', { key: 'K1' }), inside = source('inside', 'key=K2');
  for (const mine of [[field, inside], [inside, field]]) {
    assert.equal(opens(mine, saved(source('inside', 'key={key}'))).used.id, 'inside');
    assert.equal(opens(mine, saved(source('field', 'key={key}'))).used.id, 'field');
    assert.equal(opens(mine, saved(source('field', 'key=K2'))).used.id, 'inside', 'an address that is whole goes before the id');
  }

  // the same address, and only what it is asked with besides differs: the id again
  const roads = source('roads', 'a=1', { wmsParams: { MAP: 'roads' } }), rail = source('rail', 'a=1', { wmsParams: { MAP: 'rail' } });
  assert.equal(opens([roads, rail], saved(rail)).used.id, 'rail');

  // sources told apart by who asks are different ones, as they always were
  const ann = source('ann', 'user=ann'), bob = source('bob', 'user=bob');
  assert.equal(opens([ann], saved(bob)).used.url, bob.url);
  assert.equal(opens([ann, bob], saved(source('x', 'user=bob'))).used.id, 'bob');
});

test('a source still waiting for its key never takes the place of one that has its own', () => {
  const broken = source('broken', 'ticket={key}'), whole = source('whole', 'ticket=1'), keyed = source('keyed', 'ticket={key}', { key: 'K' });
  // (the copy a device not updated yet made of its own source, and saved the project with)
  assert.equal(opens([whole, broken], saved(broken)).used.id, 'whole');
  assert.equal(opens([broken, whole], saved(broken)).used.id, 'whole');
  assert.equal(opens([broken, keyed], saved(broken)).used.id, 'keyed');
  // nor does it keep out one a file brings
  const r = opens([broken], saved(source('broken', 'ticket=9')));
  assert.equal(r.used.url, 'https://w.example.com/wms?ticket=9');
  assert.equal(r.count, 2);
  // alone, it is the one there is
  assert.equal(opens([broken], saved(broken)).used.id, 'broken');
  assert.equal(opens([broken], saved(broken)).count, 1);
});

test('what is no layer of a blended map is dropped, with its opacity, wherever the map goes', () => {
  const layer = at => ({ type: 'xyz', url: 'https://' + at + '.example.com/{z}/{x}/{y}' });
  const odd = { id: 'm', name: 'm', type: 'multi', url: layer('a').url, alphas: [1, 0.2, 0.5, 0.3], sublayers: [layer('a'), null, layer('b'), 'x'] };
  const right = Object.assign({}, odd, { alphas: [1, 0.5], sublayers: [layer('a'), layer('b')] });
  const { MB, used } = opens([], saved(odd));
  assert.deepEqual(plain(used), right, 'opened');
  assert.deepEqual(plain(MB.serializeProject()).tileProviders, [right], 'and saved');
  // one an earlier version left in this device's list, or in a stored project
  assert.deepEqual(plain(page([odd]).serializeProject()).tileProviders, [right]);
  assert.deepEqual(plain(MB.withoutCredentials(saved(odd))).tileProviders, [right]);
  assert.deepEqual(plain(MB.projectForFile(saved(odd))).tileProviders, [right]);
});

test('an address wrapped over lines is the same one: on both devices, saved by either, and its credential is still seen', () => {
  const whole = 'https://w.example.com/wms?map=a&api_key=SECRET&token=SECRET', clean = 'https://w.example.com/wms?map=a&api_key={key}&token={key}';
  const wrapped = 'https://w.exam\nple.com/\r\n\twms?map=a&api\n_key=SECRET&to\tken=SEC\nRET';
  const mine = Object.assign(source('mine', ''), { url: wrapped, wmsParams: { 'to\nken': 'SECRET', MAP: 'a' } });

  // the device that has it so: its projects are written without the breaks, and open with its own source again
  const here = page([plain(mine)]), p = plain(here.serializeProject());
  assert.equal(p.tileProviders[0].url, clean);
  assert.equal(p.basemap.tiles, clean);
  assert.deepEqual(p.tileProviders[0].wmsParams, { MAP: 'a' });
  // and as 0.21.4 stored it, breaks and all, with the credential whose name is broken in two still in it
  const older = Object.assign(plain(p), { basemap: Object.assign({}, p.basemap, { tiles: wrapped }), tileProviders: [plain(mine)] });
  for (const file of [p, older]) {
    here.state.basemap = 'osm';
    here.loadProject(plain(file));
    assert.equal(here.state.basemap, 'custom:mine');
    assert.deepEqual(plain(here.settings.providers), [mine], 'as it was, and no second copy');
  }

  // another device: it is added, the map is its base map, and a save there keeps it
  for (const [file, url] of [[p, clean], [older, whole]]) {
    const { MB, used } = opens([], file);
    assert.equal(used.url, url);
    const again = plain(MB.serializeProject());
    assert.equal(again.basemap.tiles, clean);
    assert.deepEqual(again.tileProviders.map(d => d.url), [clean]);
  }
  // the copy for the cloud, and the one written to a file without being opened
  for (const out of [here.withoutCredentials(older), here.projectForFile(older)].map(plain)) {
    assert.equal(out.basemap.tiles, clean);
    assert.deepEqual(out.tileProviders.map(d => d.url), [clean]);
    assert.ok(!/SEC|RET/.test(JSON.stringify(out)));
  }

  // a blended map's layers, a data layer, and the {key} a source waits for
  const layer = at => ({ type: 'xyz', url: 'https://' + at + '.example.com/{z}/\n{x}/{y}?to\nken=SECRET' });
  const blended = { id: 'm', name: 'm', type: 'multi', url: layer('a').url, alphas: [1, 1], sublayers: [layer('a'), layer('b')] };
  const { MB, used } = opens([], saved(blended));
  assert.deepEqual(plain(used.sublayers).map(l => l.url), ['a', 'b'].map(at => 'https://' + at + '.example.com/{z}/{x}/{y}?token=SECRET'));
  assert.deepEqual(plain(MB.serializeProject()).tileProviders[0].sublayers.map(l => l.url), ['a', 'b'].map(at => 'https://' + at + '.example.com/{z}/{x}/{y}?token={key}'));
  const pads = Object.assign(saved(source('w', 'map=a')), { customDataSources: [{ id: 'c', name: 'Pads', url: 'https://d.example.com/\nFeatureServer/0?to\nken=SECRET' }] });
  assert.equal(opens([], pads).MB.settings.dataServices[0].url, 'https://d.example.com/FeatureServer/0?token=SECRET');
  assert.equal(plain(MB.withoutCredentials(pads)).customDataSources[0].url, 'https://d.example.com/FeatureServer/0?token={key}');
  assert.equal(opens([source('waits', 'ticket={k\ney}'), source('whole', 'ticket=1')], saved(source('waits', 'ticket={key}'))).used.id, 'whole');

  // any other control character: no address, as before
  assert.equal(opens([], saved(source('w', 'map=\u0000a'))).count, 0);
});

test('a credential is seen with the indentation of a wrapped line around its name or in it, in every copy that is written', () => {
  for (const q of ['map=a&      token=SECRET', 'map=a&to\n    ken=SECRET', 'token   =SECRET', '%20token=SECRET', 'map=a&\n      api_\n      key=SECRET']) {
    const def = source('w', q, { wmsParams: { '  token': 'SECRET', 'to\n    ken': 'SECRET', MAP: 'a b' } });
    const MB = page([plain(def)]), p = plain(MB.serializeProject()), stored = Object.assign(plain(p), { basemap: Object.assign({}, p.basemap, { tiles: def.url }), tileProviders: [plain(def)] });
    for (const out of [p, plain(MB.withoutCredentials(stored)), plain(MB.projectForFile(stored))]) {
      assert.ok(!JSON.stringify(out).includes('SECRET'), JSON.stringify(q) + ' -> ' + JSON.stringify(out.tileProviders));
      assert.deepEqual(out.tileProviders[0].wmsParams, { MAP: 'a b' });
    }
    // and the source here is found again, by what was written and by what an earlier version stored, key and all
    for (const file of [p, stored]) {
      MB.state.basemap = 'osm';
      MB.loadProject(plain(file));
      assert.equal(MB.state.basemap, 'custom:w');
      assert.deepEqual(plain(MB.settings.providers), [def]);
    }
  }
});
