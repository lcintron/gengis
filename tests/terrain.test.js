'use strict';
// Relief shading: the layer and its place in the stack, the tiles the engine is handed (js/mapkit/terrain.js), the
// switch with its credit, and what of it a project file holds (js/terrainui.js, js/project.js). The engine is told
// things and draws nothing here; tests/e2e/terrain.spec.js looks at the picture in a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { loadDraw, read } = require('./drawkit');

const plain = v => JSON.parse(JSON.stringify(v));

// A map with the relief's file on it, at the app's zoom 12: tiles of level 11. The device has the tiles in `stored`
// ('z/x/y' -> what the store answers); the service answers with what `net` gives for one, or holds it back.
function ready(net) {
  const a = { local: [], asked: [], called: [], dropped: [], refreshed: [], made: [], stored: new Map(), timers: [], now: 0, protocols: {}, net: net || (() => TILE) };
  let context = null;
  Object.assign(a, loadDraw({ zoom: 12 }, ctx => {
    context = ctx;
    Object.assign(ctx, {
      Blob: function (parts) { this.bytes = parts[0]; }, Uint8ClampedArray, AbortController,
      ImageData: function (w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); },
      createImageBitmap: async (what, opts) => { a.made.push({ what, opts }); if (what.bytes === 'junk') throw new Error('not a picture'); return { width: what.width || 512, height: what.height || 512, of: what }; }
    });
    ctx.window.maplibregl.addProtocol = (scheme, fn) => { a.protocols[scheme] = fn; };
  }));
  a.listeners = {};
  context.document.addEventListener = (t, fn) => { a.listeners[t] = fn; };
  // a clock of its own: the waits before a tile is asked for again are what is looked at
  context.setTimeout = (fn, ms) => { a.timers.push({ fn, at: a.now + (ms || 0) }); return a.timers.length; };
  context.clearTimeout = n => { if (n) a.timers[n - 1].fn = null; };
  a.tick = async ms => {
    for (const end = a.now + (ms || 0); ;) {
      await settle();
      const next = a.timers.filter(t => t.fn && t.at <= end).sort((x, y) => x.at - y.at)[0];
      if (!next) { a.now = end; return; }
      a.now = next.at; const fn = next.fn; next.fn = null; fn();
    }
  };
  a.hide = hidden => { context.document.hidden = hidden; a.listeners.visibilitychange(); };
  a.gl.refreshTiles = (id, tiles) => { assert.equal(id, a.map._relief); tiles.forEach(t => a.refreshed.push(t.z + '/' + t.x + '/' + t.y)); };
  a.base = true;
  a.map.baseMapLoaded = () => a.base;
  a.MB.elevStore = {
    async get(src, z, x, y, o) {
      const key = z + '/' + x + '/' + y;
      assert.equal(src, 'mapterhorn');
      if (o && o.local) { a.local.push(key); if (o.signal) a.signal = o.signal; return a.stored.get(key) || { bytes: null, status: 0, reason: 'unstored', from: null }; }
      a.asked.push(key);
      if (!o) return a.stored.get(key);
      const r = await Promise.race([a.net(key), new Promise((res, rej) => o.signal.addEventListener('abort', () => { a.called.push(key); rej(new Error('called off')); }))]);
      if (r.bytes || r.reason === 'absent') a.stored.set(key, r);
      return r;
    },
    drop: (src, z, x, y) => { a.dropped.push(z + '/' + x + '/' + y); a.stored.delete(z + '/' + x + '/' + y); }
  };
  vm.runInContext(read('js/mapkit/terrain.js'), context, { filename: 'terrain.js' });
  a.relief = () => a.gl.order.filter(id => id.startsWith('mb-relief'));
  a.tile = (z, x, y, abort) => a.protocols['gengis-dem']({ url: 'gengis-dem://t/' + z + '/' + x + '/' + y }, abort);
  a.refuse = async (z, x, y) => assert.rejects(a.tile(z, x, y), e => e.status === 404 && !/https?:|mapterhorn|\d/.test(e.message));
  a.letGo = (z, x, y) => a.gl.fire('dataabort', { sourceId: a.map._relief, coord: { canonical: { z, x, y } } });
  return a;
}
const settle = async () => { for (let i = 0; i < 12; i++) await null; };
const TILE = { bytes: 'tile', status: 200, reason: null }, FAILED = { bytes: null, status: 500, reason: 'failed' }, SEA = { bytes: null, status: 404, reason: 'absent' };
const never = () => new Promise(() => {});

const baseMap = { kind: 'xyz', url: 'https://tiles.test/{z}/{x}/{y}.png', options: { maxZoom: 19 } };

/* ---------------------------------------------------------------- the layer */

test('until relief is switched on there is no protocol, no source and no request', async () => {
  const a = ready();
  a.map.setRelief(false);
  assert.deepEqual([Object.keys(a.protocols), a.relief(), Object.keys(a.gl.sources).filter(s => /relief/.test(s)), a.asked], [[], [], [], []]);
});

test('relief lies on the base map and under everything drawn, whichever comes or goes', () => {
  const a = ready();
  a.map.setBaseMap(baseMap);
  a.kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(a.map);
  a.map.drawNow();
  a.map.setRelief(true);
  const order = () => a.gl.order.map(id => (id.startsWith('mb-basemap') ? 'base' : id.startsWith('mb-relief') ? 'relief' : 'drawn')).filter((v, i, l) => v !== l[i - 1]);
  assert.deepEqual(order(), ['base', 'relief', 'drawn']);
  a.map.setBaseMap(Object.assign({}, baseMap, { url: 'https://other.test/{z}/{x}/{y}.png' }));
  assert.deepEqual(order(), ['base', 'relief', 'drawn'], 'another base map goes under it');
  a.kit.polygon([[0, 0], [0, 2], [2, 2]], { fill: true }).addTo(a.map);
  a.map.drawNow();
  assert.deepEqual(order(), ['base', 'relief', 'drawn'], 'and another object over it');
  assert.equal(a.map.baseMapUnderneath(), true);
});

test('off leaves neither a layer nor a source; asked for twice it is there once', () => {
  const a = ready();
  a.map.setRelief(true);
  a.map.setRelief(true);
  assert.equal(a.relief().length, 1);
  const first = a.relief()[0];
  a.map.setRelief(false);
  assert.deepEqual([a.relief(), Object.keys(a.gl.sources).filter(s => /relief/.test(s))], [[], []]);
  a.map.setRelief(true);
  assert.notEqual(a.relief()[0], first, 'a name of its own each time, or the engine would keep the old tiles');
});

test('what the engine is told: our own address, the depth of the data, and a shading that weakens where it is stretched', () => {
  const a = ready();
  a.map.setRelief(true);
  const id = a.relief()[0], src = a.gl.sources[id], layer = a.gl.layers[id];
  assert.deepEqual([src.type, plain(src.tiles), src.encoding, src.tileSize, src.maxzoom], ['raster-dem', ['gengis-dem://t/{z}/{x}/{y}'], 'terrarium', 512, 12]);
  assert.equal(layer.minzoom, 4, 'from the zoom the app calls 5');
  const stops = plain(layer.paint['hillshade-exaggeration']).slice(3), at = z => stops[stops.indexOf(z) + 1];
  assert.ok(at(17) < at(13) && at(4) < at(7), 'weaker far out and close in');
});

/* ---------------------------------------------------------------- the tiles */

test('a tile this device has is handed on untouched, with nothing asked for', async () => {
  const a = ready();
  a.map.setRelief(true);
  a.stored.set('11/1068/722', TILE);
  const abort = new AbortController();
  const r = await a.tile(11, 1068, 722, abort);
  assert.equal(r.data.of.bytes, 'tile');
  assert.equal(a.signal, abort.signal);
  assert.deepEqual(plain(a.made[0].opts), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }, 'the pixels are heights: nothing may touch them');
  await a.tick();
  assert.deepEqual(a.asked, []);
  // one that is due to be fetched again is shown all the same
  a.stored.set('11/1/1', Object.assign({ old: true }, TILE));
  await a.tile(11, 1, 1);
  assert.deepEqual(a.asked, ['11/1/1']);
});

test('where the service has nothing the ground is level at 0 m, a picture of its own for every tile', async () => {
  const a = ready();
  a.map.setRelief(true);
  a.stored.set('11/1/1', SEA); a.stored.set('11/1/2', SEA);
  const one = (await a.tile(11, 1, 1)).data, two = (await a.tile(11, 1, 2)).data;
  assert.notEqual(one, two, 'the engine gives each away');
  assert.deepEqual([one.width, Array.from(one.of.data.slice(0, 4)), Array.from(one.of.data.slice(-4))], [512, [128, 0, 0, 255], [128, 0, 0, 255]]);
});

test('no tile holds a place of the engine\'s while the service is waited for: it is refused at once, and given when it is there', async () => {
  let answer;
  const a = ready(() => new Promise(r => { answer = r; }));
  a.map.setRelief(true);
  await a.refuse(11, 5, 6); // (this would not come back at all if it waited)
  await a.tick();
  assert.deepEqual([a.asked, a.refreshed, a.map.reliefMissing(), a.map.reliefLoading()], [['11/5/6'], [], 1, 1]);
  answer(TILE);
  await a.tick();
  assert.deepEqual([a.refreshed, a.map.reliefMissing()], [['11/5/6'], 0]);
  assert.equal((await a.tile(11, 5, 6)).data.of.bytes, 'tile');
  await assert.rejects(a.protocols['gengis-dem']({ url: 'gengis-dem://t/x' }));
});

test('six downloads at a time, and two while the base map is still loading', async () => {
  const a = ready(never);
  a.map.setRelief(true);
  a.base = false;
  for (let x = 0; x < 20; x++) await a.refuse(11, x, 0);
  await a.tick();
  assert.equal(a.asked.length, 2);
  a.base = true;
  a.gl.fire('moveend');
  await a.tick();
  assert.equal(a.asked.length, 6);
  // what has left the view is called off or never asked for, and makes room
  for (let x = 0; x < 10; x++) a.letGo(11, x, 0);
  await a.tick();
  assert.deepEqual([a.called.length, a.asked.slice(6)], [6, ['11/10/0', '11/11/0', '11/12/0', '11/13/0', '11/14/0', '11/15/0']]);
  // a world drawn twice has a tile twice: it is wanted until both are gone
  await a.refuse(11, 19, 0);
  a.letGo(11, 19, 0);
  assert.equal(a.map.reliefMissing(), 10);
  a.map.setRelief(false);
  await a.tick();
  assert.deepEqual([a.called.length, a.map.reliefMissing()], [12, 0], 'switched off, all is called off');
});

test('the coarser tiles the engine asks for meanwhile come from this device or not at all, until the view needs them', async () => {
  const a = ready(never);
  a.map.setRelief(true);
  await a.refuse(11, 8, 8);
  await a.refuse(10, 4, 4);
  a.stored.set('9/2/2', TILE);
  await a.tile(9, 2, 2);
  await a.tick();
  assert.deepEqual([a.asked, a.map.reliefMissing()], [['11/8/8'], 1]);
  // zoomed out onto it: the engine has it already, and does not ask a second time
  a.gl._zoom = 10;
  a.letGo(11, 8, 8);
  a.gl.fire('moveend');
  await a.tick();
  assert.deepEqual(a.asked, ['11/8/8', '10/4/4']);
  // a tilted view is drawn from several levels
  const b = ready(never);
  b.map.setRelief(true);
  b.gl._pitch = 60;
  await b.refuse(11, 8, 8); await b.refuse(10, 4, 4); await b.refuse(9, 30, 30);
  await b.tick();
  assert.deepEqual(b.asked, ['11/8/8', '9/30/30']);
});

test('tiles that did not come are asked for again, less and less often, until all are there', async () => {
  const a = ready(() => FAILED);
  a.map.setRelief(true);
  const when = [];
  a.net = () => { when.push(a.now / 1000); return FAILED; };
  await a.refuse(11, 5, 6);
  await a.tick(600000);
  assert.deepEqual(when, [0, 5, 20, 65, 185, 305, 425, 545], 'two minutes apart in the end');
  a.net = () => TILE;
  await a.tick(120000);
  assert.deepEqual(a.refreshed, ['11/5/6']);
  await a.tile(11, 5, 6);
  const n = a.asked.length;
  await a.tick(3600000);
  assert.equal(a.asked.length, n, 'nothing is missing: nothing is asked for');
  // trouble later on is new trouble
  when.length = 0;
  const from = a.now / 1000;
  a.net = () => { when.push(a.now / 1000 - from); return { bytes: null, status: 0, reason: 'limit' }; };
  await a.refuse(11, 7, 7);
  await a.tick(6000);
  assert.deepEqual(when, [0, 5]);
});

test('nobody is asked again while the page is hidden, relief is off, or the tile is out of the view', async () => {
  const a = ready(() => FAILED);
  a.map.setRelief(true);
  await a.refuse(11, 5, 6);
  await a.tick();
  a.hide(true);
  await a.tick(3600000);
  assert.equal(a.asked.length, 1);
  a.hide(false);
  await a.tick(20000);
  assert.equal(a.asked.length, 2, 'shown again');
  a.letGo(11, 5, 6);
  await a.tick(3600000);
  assert.equal(a.asked.length, 2);
  await a.refuse(11, 5, 7);
  await a.tick();
  a.map.setRelief(false);
  await a.tick(3600000);
  assert.equal(a.asked.length, 3);
});

test('a tile that failed while the view was not drawn from it is asked for again once it is', async () => {
  let answer;
  const a = ready(() => new Promise(r => { answer = r; }));
  a.map.setRelief(true);
  await a.refuse(11, 5, 6);
  await a.tick();
  a.gl._zoom = 12; // zoomed in: the engine keeps it, to show meanwhile
  a.gl.fire('moveend');
  answer(FAILED);
  await a.tick(3600000);
  assert.equal(a.asked.length, 1);
  a.gl._zoom = 11;
  a.gl.fire('moveend');
  await a.tick(5000);
  assert.equal(a.asked.length, 2);
});

test('back online they are asked for at once', async () => {
  const a = ready(() => FAILED);
  a.map.setRelief(true);
  await a.refuse(11, 5, 6);
  await a.tick(70000);
  const n = a.asked.length;
  a.map.refreshRelief();
  await a.tick();
  assert.equal(a.asked.length, n + 1);
  await a.tick(5000);
  assert.equal(a.asked.length, n + 2, 'and the waits begin anew');
});

test('bytes that are no tile are refused, the store is rid of them, and they are not fetched again in a hurry', async () => {
  const a = ready(() => ({ bytes: 'junk', status: 200, reason: null }));
  a.map.setRelief(true);
  a.stored.set('11/7/8', { bytes: 'junk', status: 200, reason: null });
  await a.refuse(11, 7, 8);
  assert.deepEqual(a.dropped, ['11/7/8']);
  await a.tick(4000);
  assert.deepEqual(a.asked, []);
  await a.tick(1000);
  assert.deepEqual(a.asked, ['11/7/8']);
});

test('switched while the graphics context is lost, relief is as wanted once the engine is back', () => {
  const a = ready();
  const lose = () => a.gl.fire('webglcontextlost');
  const back = () => { a.gl.fire('webglcontextrestored'); a.gl.fire('style.load'); };
  a.map.setRelief(true);
  lose();
  const was = a.gl.getLayer;
  a.gl.getLayer = () => { throw new Error('there is no style'); }; // (as the engine has it)
  a.map.setRelief(false);
  a.gl.getLayer = was;
  back();
  assert.deepEqual([a.relief(), Object.keys(a.gl.sources).filter(k => /relief/.test(k))], [[], []]);
  lose();
  a.map.setRelief(true);
  assert.deepEqual(a.relief(), []);
  back();
  assert.equal(a.relief().length, 1);
  const id = a.relief()[0];
  lose(); a.map.setRelief(false); a.map.setRelief(true); back();
  assert.deepEqual(a.relief(), [id], 'and nothing is done where nothing changed');
});

/* ---------------------------------------------------------------- the switch, the credit, the project */

function app() {
  const credits = [], shaded = [], listeners = {}, box = { innerHTML: '', tick: null, querySelector: () => (box.tick = { addEventListener: (t, fn) => { box.change = fn; }, focus() {} }) };
  const L = { featureGroup: () => ({ options: {}, addTo() { return this; }, eachLayer() {}, hasLayer: () => false }), latLng: (a, b) => ({ lat: a, lng: b }), latLngBounds: () => ({ isValid: () => false }) };
  const ctx = { L, console: { warn() {}, log() {}, error() {} }, Math, Date, JSON, Object, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    window: { addEventListener: (t, fn) => { listeners[t] = fn; } },
    document: { activeElement: null, getElementById: id => (id === 'terrainSection' ? box : null), createElement: () => ({ style: {}, appendChild() {} }) } };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/project.js', 'js/terrainui.js']) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB, saves = [];
  Object.assign(MB, { defaultStyle: {}, defaultMeasureStyle: {},
    APP: { name: 'GenGIS', version: 'test' }, settings: { providers: [], dataServices: [], keys: {} }, saveSettings() {}, getProvider: () => null, dataCatalog: [], setBasemap() {},
    autosave: () => saves.push(1), multi: new Set(), selected: null, toast() {}, featureLayers: {}, flushEdits: () => false,
    currentStyle: {}, measureStyle: {}, features: { draft: () => null, settleDraft() {}, leaveText() {}, rebuild: fn => fn() }, applyZOrder() {}, dropFromSelection() {},
    clearAll() { MB.state.layers = []; MB.groups = {}; MB.state.activeLayerId = null; },
    map: { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, setView() {}, setRelief: on => shaded.push(on), refreshRelief: () => shaded.push('again'),
      attributionControl: { addAttribution: t => credits.push('+' + t), removeAttribution: t => credits.push('-' + t) } }
  });
  MB.newProject();
  MB.terrain.init();
  saves.length = 0;
  return { MB, credits, shaded, saves, box, listeners };
}
const reopen = (a, p) => { a.MB.loadProject(plain(p)); return a.MB.state.terrain.relief; };

test('a project without relief is written as it always was, and one with it brings it along', () => {
  const a = app();
  assert.equal('terrain' in a.MB.serializeProject(), false, 'not a byte more');
  a.MB.terrain.setRelief(true);
  const p = plain(a.MB.serializeProject());
  assert.deepEqual(p.terrain, { relief: true });
  assert.equal(p.schema, a.MB.PROJECT_SCHEMA, 'and no new schema: an older version opens it without a warning');
  assert.equal(a.saves.length, 1);
  assert.deepEqual(plain(a.MB.projectForFile(p)).terrain, { relief: true }, 'nor is it lost from a stored project written to a file unopened');
  a.MB.newProject();
  assert.equal(a.MB.terrain.relief, false, 'a new project starts without');
  assert.equal(reopen(a, p), true);
  assert.equal(a.shaded[a.shaded.length - 1], true, 'and the map is told');
});

test('only a true is on, whatever a file holds', () => {
  const a = app(), p = plain(a.MB.serializeProject());
  for (const terrain of [undefined, null, true, 'on', [], { relief: 'true' }, { relief: 1 }, { relief: { a: 1 } }, { relief: false, threeD: true }]) {
    assert.equal(reopen(a, Object.assign({}, p, { terrain })), false, JSON.stringify(terrain));
    assert.equal('terrain' in a.MB.serializeProject(), false);
  }
});

test('undo and redo leave the switch where it is', () => {
  const a = app();
  const step = a.MB.serializeProject({ noView: true });
  assert.equal('terrain' in step, false);
  a.MB.terrain.setRelief(true);
  a.MB.loadProject(step, { keepView: true, keepHistory: true });
  assert.equal(a.MB.terrain.relief, true);
  assert.equal('terrain' in a.MB.serializeProject({ noView: true }), false);
});

test('the credit is up exactly while relief is, in words of its own', () => {
  const a = app();
  assert.deepEqual(a.credits, []);
  a.MB.terrain.setRelief(true);
  a.MB.emit('project');
  assert.equal(a.credits.length, 1, 'once');
  assert.match(a.credits[0], /^\+Relief: .*mapterhorn\.com\/attribution.*Mapterhorn<\/a>, Copernicus GLO-30$/);
  // an exported picture leaves the readout's credit out (js/export.js), and must not leave this one out with it
  assert.equal(read('js/elevation.js').includes(a.credits[0].slice(1)), false);
  a.MB.terrain.setRelief(false);
  assert.deepEqual(a.credits.map(c => c[0]), ['+', '-']);
});

test('Settings shows the switch as it is, however it was switched, and says who is contacted', () => {
  const a = app();
  a.MB.terrain.renderSection();
  assert.doesNotMatch(a.box.innerHTML, / checked/);
  assert.match(a.box.innerHTML, /aria-describedby="setReliefHint"/);
  assert.match(a.box.innerHTML, /tiles\.mapterhorn\.com/);
  a.MB.terrain.setRelief(true);
  assert.match(a.box.innerHTML, / checked> Relief shading/);
  a.box.change({ target: { checked: false } });
  assert.equal(a.MB.terrain.relief, false);
  a.listeners.online();
  assert.equal(a.shaded[a.shaded.length - 1], 'again', 'back online: tiles that did not come are asked for again');
});
