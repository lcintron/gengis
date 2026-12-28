'use strict';
// Relief shading: the layer and its place in the stack, the tiles the engine is handed (js/mapkit/terrain.js), the
// switch with its credit, and what of it a project file holds (js/terrainui.js, js/project.js). The engine is told
// things and draws nothing here; tests/e2e/terrain.spec.js looks at the picture in a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { loadDraw, read } = require('./drawkit');

const plain = v => JSON.parse(JSON.stringify(v));

// A map with the relief's file on it. store: what MB.elevStore.get answers.
function ready(store) {
  const asked = [], dropped = [], protocols = {}, made = [];
  let context = null;
  const a = loadDraw({ zoom: 12 }, ctx => {
    context = ctx;
    Object.assign(ctx, {
      Blob: function (parts) { this.bytes = parts[0]; }, Uint8ClampedArray,
      ImageData: function (w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); },
      createImageBitmap: async (what, opts) => { made.push({ what, opts }); if (what.bytes === 'junk') throw new Error('not a picture'); return { width: what.size || what.width || 512, height: what.height || 512, of: what }; }
    });
    ctx.window.maplibregl.addProtocol = (scheme, fn) => { protocols[scheme] = fn; };
  });
  a.MB.elevStore = {
    get: async (src, z, x, y, o) => { asked.push({ src, z, x, y, signal: o.signal, budget: o.budget }); return store ? store(z, x, y) : { bytes: 'tile', status: 200, reason: null, from: 'network' }; },
    drop: (...at) => dropped.push(at.join('/'))
  };
  vm.runInContext(read('js/mapkit/terrain.js'), context, { filename: 'terrain.js' });
  const relief = () => a.gl.order.filter(id => id.startsWith('mb-relief'));
  return Object.assign(a, { asked, dropped, protocols, made, relief, tile: (z, x, y, abort) => protocols['gengis-dem']({ url: 'gengis-dem://t/' + z + '/' + x + '/' + y }, abort) });
}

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

test('a tile comes from the store and is handed on untouched, with the engine\'s own signal to call it off', async () => {
  const a = ready();
  a.map.setRelief(true);
  const abort = new AbortController();
  const r = await a.tile(11, 1068, 722, abort);
  assert.equal(r.data.of.bytes, 'tile');
  assert.deepEqual(a.asked.map(q => [q.src, q.z, q.x, q.y, q.signal === abort.signal]), [['mapterhorn', 11, 1068, 722, true]]);
  assert.deepEqual(plain(a.made[0].opts), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }, 'the pixels are heights: nothing may touch them');
});

test('where the service has nothing the ground is level at 0 m, a picture of its own for every tile', async () => {
  const a = ready(() => ({ bytes: null, status: 404, reason: 'absent' }));
  a.map.setRelief(true);
  const one = (await a.tile(12, 1, 1)).data, two = (await a.tile(12, 1, 2)).data;
  assert.notEqual(one, two, 'the engine gives each away');
  assert.deepEqual([one.width, Array.from(one.of.data.slice(0, 4)), Array.from(one.of.data.slice(-4))], [512, [128, 0, 0, 255], [128, 0, 0, 255]]);
});

test('a tile that does not come is refused without a word of where it was asked for, and asked for again once back online', async () => {
  let down = true;
  const a = ready(() => (down ? { bytes: null, status: 0, reason: 'failed' } : { bytes: 'tile', status: 200, reason: null }));
  a.map.setRelief(true);
  const was = a.relief()[0];
  a.map.refreshRelief();
  assert.equal(a.relief()[0], was, 'nothing failed: nothing is done');
  await assert.rejects(a.tile(12, 5, 6), e => !/https?:|mapterhorn|12|5|6/.test(e.message));
  down = false;
  a.map.refreshRelief();
  assert.equal(a.relief().length, 1);
  assert.notEqual(a.relief()[0], was);
  a.map.setRelief(false);
  a.map.refreshRelief();
  assert.deepEqual(a.relief(), [], 'and never while it is off');
  await assert.rejects(a.protocols['gengis-dem']({ url: 'gengis-dem://t/x' }));
});

test('bytes that are no tile are refused, and the store is rid of them', async () => {
  const a = ready((z) => ({ bytes: z === 12 ? 'junk' : 'tile', status: 200, reason: null }));
  a.map.setRelief(true);
  await assert.rejects(a.tile(12, 7, 8));
  assert.deepEqual(a.dropped, ['mapterhorn/12/7/8']);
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
