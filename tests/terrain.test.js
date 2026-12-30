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
  a.context = context;
  context.Date = Object.assign(function () {}, { now: () => a.now });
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
  a.gl.refreshTiles = (id, tiles) => { assert.ok(id && (id === a.map._relief || id === a.map._groundSource), 'a source that is there'); tiles.forEach(t => a.refreshed.push(t.z + '/' + t.x + '/' + t.y)); };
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

test('a tile that is not here is followed by a frame, so that the map can say it is done; one called off is not', async () => {
  const a = ready(never);
  a.map.setRelief(true);
  let frames = 0;
  a.gl.triggerRepaint = () => { frames++; };
  await a.refuse(11, 5, 6);
  assert.equal(frames, 1);
  const off = new AbortController();
  off.abort();
  await assert.rejects(a.tile(11, 5, 7, off));
  assert.equal(frames, 1);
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

test('a tile is downloaded once it has been wanted for a moment, whether the view moves or not; the first view waits for nothing', async () => {
  const a = ready();
  a.map.setRelief(true);
  await a.refuse(11, 1, 1);
  await a.tick(1);
  assert.deepEqual(a.asked, ['11/1/1'], 'just switched on');
  await a.tick(1000);
  a.stored.set('11/5/5', TILE);
  // a quick zoom: each is out of the view again before its time
  for (let i = 0; i < 5; i++) {
    a.gl.fire('move');
    await a.refuse(11, 2, i);
    assert.ok((await a.tile(11, 5, 5)).data, 'from this device');
    await a.tick(60);
    a.letGo(11, 2, i);
  }
  assert.deepEqual(a.asked, ['11/1/1'], 'nothing for what was passed over');
  // a long slow pan: a new one now and then, and never a pause
  for (let i = 0; i < 40; i++) {
    a.gl.fire('move');
    if (i % 10 === 0) await a.refuse(11, 3, i / 10);
    await a.tick(16);
  }
  assert.deepEqual(a.asked.slice(1), ['11/3/0', '11/3/1', '11/3/2', '11/3/3']);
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
  assert.deepEqual(when.map(s => Math.round(s * 10) / 10), [0.1, 5.1]);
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
  await a.tick(100);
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

/* ---------------------------------------------------------------- the ground standing up */

// The engine with ground of its own to stand up: `heights(z, x, y)` in meters at a place in shares of the world, drawn in
// the tiles of one level, under a camera that looks at the plane straight down (what is far off the ground is nearer).
function standing(heights, z) {
  const a = ready(), gl = a.gl;
  a.told = [];
  gl.terrain = null;
  gl.painter = { terrainFacilitator: { depthDirty: false } };
  gl.stop = () => {};
  gl.handlers = {};
  // (its zoom is the engine's own; the end of a drag over hills adds `a.hill` to it for ground at its whole height)
  const Transform = function () { Object.assign(this, { elevation: 0, center: { lng: 0, lat: 0 }, tileZoom: z }); };
  Transform.prototype = { get zoom() { return gl._zoom; }, setZoom(v) { gl._zoom = v; }, setElevation(e) { this.elevation = e; }, recalculateZoomAndCenter(t) { gl._zoom += a.hill * t.exaggeration; } };
  gl.transform = new Transform();
  a.hill = 0;
  gl.getTerrain = () => gl.terrain && gl.terrain.options;
  gl.setTerrain = o => {
    a.told.push(o && Object.assign({}, o));
    gl.terrain = o && {
      options: o, exaggeration: o.exaggeration,
      tileManager: { getRenderableTiles: () => { const all = [], n = 1 << z; for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) all.push({ tileID: { canonical: { z, x, y } } }); return all; } },
      getMinMaxElevation: () => ({ minElevation: a.lo * gl.terrain.exaggeration, maxElevation: a.hi * gl.terrain.exaggeration }),
      getElevation: (id, x, y, extent) => heights((id.canonical.x + x / extent) / (1 << z), (id.canonical.y + y / extent) / (1 << z)) * gl.terrain.exaggeration,
      getElevationForLngLatZoom: () => 100 * gl.terrain.exaggeration
    };
    // (the tile for a place, `a.here` there, or a coarser one with heights; never when asked for the first alone, as the engine sometimes does not know it)
    if (o) gl.terrain.tileManager.getSourceTile = (id, orCoarser) => (orCoarser && a.here ? { dem: {}, tileID: { overscaledZ: a.here(id) ? 12 : 9 } } : null);
    if (o) gl.terrain.tileManager.deltaZoom = 1;
    if (o) gl.terrain._getOverscaledTileIDFromLngLatZoom = place => ({ tileID: { lng: place.lng, lat: place.lat, overscaledZ: 14 } });
    if (o) Object.assign(gl.terrain, a.engineTerrain);
  };
  a.lo = 0; a.hi = 1000;
  a.tilt = pitch => { gl._pitch = pitch; gl.fire('move'); if (!a.moving) gl.fire('moveend'); };
  gl.isMoving = () => !!a.moving;
  // switched on or off while tilted: the frames until it is up or gone, and the share of its height at each
  a.sink = () => { const seen = []; for (let i = 0; i < 1000 && a.map._groundTurn && a.map._ground && (a.map._groundRise > 0 && a.map._groundRise < 1 || !i); i++) { a.now += 40; a.frame(); if (gl.terrain) seen.push(gl.terrain.exaggeration); } return seen; };
  return a;
}

test('the ground stands only while the map is tilted, and off or flat it asks the engine nothing', () => {
  const a = standing(() => 0, 1);
  a.tilt(40);
  a.tilt(0);
  assert.deepEqual([a.map.hasTerrain(), a.told, Object.keys(a.protocols)], [false, [], []], 'off: nothing at all');
  a.map.setGround(true);
  assert.deepEqual([a.map.hasTerrain(), a.told], [false, []], 'on, but flat');
  a.tilt(40);
  const id = a.map._groundSource;
  assert.deepEqual([a.map.hasTerrain(), a.told], [true, [{ source: id, exaggeration: 1 }]]);
  assert.deepEqual([a.gl.sources[id].type, a.gl.sources[id].tileSize, a.gl.sources[id].encoding, a.gl.sources[id].maxzoom], ['raster-dem', 256, 'terrarium', 12]);
  a.tilt(0);
  assert.deepEqual([a.map.hasTerrain(), a.told.length, a.told[1]], [false, 2, null]);
  a.tilt(30);
  a.map.setGround(false);
  assert.ok(a.map.hasTerrain(), 'it sinks');
  a.sink();
  assert.deepEqual([a.map.hasTerrain(), a.map._groundSource, Object.keys(a.gl.sources).filter(k => /ground/.test(k))], [false, null, []]);
});

test('the ground grows out of the flat map with the tilt, without a jump, and is told so once a frame', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.moving = true;
  let last = 0;
  for (let pitch = 0.5; pitch <= 60; pitch += 0.5) {
    a.tilt(pitch);
    const share = a.gl.terrain.exaggeration;
    assert.ok(share >= last && share - last < 0.04, 'at ' + pitch);
    last = share;
  }
  assert.equal(last, 1);
  assert.equal(a.told.length, 1, 'the engine is not made to begin anew for it');
  a.tilt(0);
  assert.deepEqual([a.map.hasTerrain(), a.gl.terrain.exaggeration], [true, 0], 'while it moves it lies flat');
  a.moving = false;
  a.gl.fire('moveend');
  assert.deepEqual([a.map.hasTerrain(), a.gl.terrain], [false, null], 'and is gone at the end');
});

test('an animation carries the middle over the ground; a drag and its glide are the engine\'s', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.moving = true;
  a.tilt(40);
  const held = (handlers, ease) => { a.gl._elevationFreeze = true; a.gl.transform.elevation = 7; a.gl.handlers = handlers; a.gl._easeOptions = ease; a.gl._easeFrameId = 1; a.gl.fire('move'); return [a.gl._elevationFreeze, a.gl.transform.elevation]; };
  assert.deepEqual(held({}, {}), [false, 100]);
  assert.deepEqual(held({ _terrainMovement: true }, {}), [true, 7]);
  assert.deepEqual(held({}, { freezeElevation: true }), [true, 7]);
});

test('heights that change where the middle got its own take it along in a drag and its glide; what it is dragged onto does not', () => {
  const a = standing(() => 0, 1), tr = a.gl.transform, drag = { _terrainMovement: true };
  let high = 0, north = 300;
  a.here = at => (at.lng ? north > 0 : high > 0);
  a.engineTerrain = { getElevationForLngLatZoom: at => (at.lng ? high && north && high + north : high) * a.gl.terrain.exaggeration };
  a.map.setGround(true);
  a.moving = true;
  a.tilt(40);
  const came = () => a.gl.fire('data', { sourceId: a.map._groundSource, tile: {} });
  for (const [handlers, ease] of [[drag, {}], [{}, { freezeElevation: true }]]) {
    high = 0;
    a.gl.handlers = {}; a.gl._easeOptions = {}; a.gl._easeFrameId = 1;
    tr.center = { lng: 0, lat: 0 };
    a.gl.fire('move');
    a.gl.handlers = handlers; a.gl._easeOptions = ease;
    a.gl._requestedCameraState = { center: tr.center, tileZoom: 1, elevation: 0, zoom: tr.zoom, setElevation(e) { this.elevation = e; }, setZoom() {} };
    a.gl.fire('move');
    high = 1200;
    came();
    assert.deepEqual([tr.elevation, a.gl._requestedCameraState.elevation], [1200, 1200], 'the heights arrive');
    a.gl._requestedCameraState.center = { lng: 1, lat: 0 };
    a.gl.fire('move');
    assert.equal(tr.elevation, 1200, 'a hill 300 m higher is passed over');
    a.tilt(10);
    assert.ok(Math.abs(tr.elevation - 1200 * a.gl.terrain.exaggeration) < 1e-9, 'it sinks with the tilt, as the ground it is from does');
    a.tilt(40);
    // onto ground that is not here, whose heights then arrive: the camera was right already
    north = 0;
    a.gl._requestedCameraState.center = { lng: 2, lat: 0 };
    a.gl.fire('move');
    north = 700;
    came();
    assert.ok(Math.abs(tr.elevation - 1200) < 1e-9, 'heights that arrive further on are none of its own');
    // and where its own is let go of by the engine, the height is kept
    a.here = at => !!at.lng;
    came();
    assert.ok(Math.abs(tr.elevation - 1200) < 1e-9);
    a.here = at => (at.lng ? north > 0 : high > 0);
    // begun over ground that is not here, and dragged on from it: then those further on are the first there are
    a.gl._requestedCameraState = null;
    a.gl.handlers = {}; a.gl._easeOptions = {};
    high = 0; tr.center = { lng: 0, lat: 0 };
    a.gl.fire('move');
    a.gl.handlers = handlers; a.gl._easeOptions = ease;
    tr.center = { lng: 3, lat: 0 };
    a.gl.fire('move');
    assert.equal(tr.elevation, 0);
    const own = a.here;
    a.here = at => !!at.lng; high = 1200; north = 100;
    came();
    assert.equal(tr.elevation, 1300, 'the ground does not rise into the camera');
    a.here = own; north = 300;
    a.gl._requestedCameraState = null;
    a.tilt(40);
  }
});

test('the zoom of a camera pushed out of a hill is never the chosen one, nor what the engine reckons from there', () => {
  const a = standing(() => 0, 1), gl = a.gl;
  let push = null;
  gl._updateElevation = () => {};
  gl._elevateCameraIfInsideTerrain = () => (push === null ? {} : { zoom: push, pitch: 30 });
  a.map.setGround(true);
  a.tilt(40);
  const chosen = gl._zoom;
  // a drag: asked for the zoom it had, pushed out to another, and the engine reckons a third from that one at its end
  gl._requestedCameraState = { center: { lng: 0, lat: 0 }, tileZoom: 1, zoom: chosen, setZoom(z) { this.zoom = z; }, setElevation() {} };
  push = chosen - 0.67;
  gl._elevateCameraIfInsideTerrain(gl._requestedCameraState);
  gl._zoom = push;
  a.hill = -3.15;
  gl.transform.recalculateZoomAndCenter(gl.terrain);
  gl._requestedCameraState = null;
  gl.fire('moveend');
  assert.ok(Math.abs(gl._zoom - (chosen - 3.82)) < 1e-9);
  assert.ok(Math.abs(a.map.flatZoom() - (chosen + 1)) < 1e-9, 'what + and - count from');
  a.tilt(0);
  assert.ok(Math.abs(gl._zoom - chosen) < 1e-9);
});

test('the two share what is wanted: a tile comes to both, and one switched off leaves the other its own', async () => {
  const a = standing(() => 0, 1);
  a.map.setRelief(true);
  a.map.setGround(true);
  a.tilt(30);
  await a.refuse(11, 1, 1);
  a.refreshed.length = 0;
  await a.tick();
  assert.deepEqual(a.refreshed, ['11/1/1', '11/1/1'], 'told to both sources');
  a.net = never;
  await a.refuse(11, 2, 1);
  a.refreshed.length = 0;
  a.map.setRelief(false);
  assert.deepEqual(a.refreshed, ['11/2/1'], 'the ground asks for its own again');
  a.map.setGround(false);
  a.sink();
  assert.equal(a.map.reliefMissing(), 0);
});

test('with the graphics context lost the engine holds no ground, and it stands again once the engine is back', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  a.gl.fire('webglcontextlost');
  assert.deepEqual([a.map.hasTerrain(), a.gl.terrain], [false, null]);
  a.tilt(45);
  assert.equal(a.told.length, 1, 'nothing meanwhile');
  a.gl.fire('style.load');
  assert.deepEqual([a.map.hasTerrain(), a.gl.terrain.exaggeration], [true, 1]);
});

test('switched off while the map is tilted the ground sinks, and switched on it comes up; changed again on the way it turns round', () => {
  const a = standing(() => 0, 1);
  a.tilt(40);
  a.map.setGround(true);
  assert.equal(a.gl.terrain.exaggeration, 0, 'from nothing');
  const up = a.sink();
  assert.ok(up.length > 5 && up.every((v, i) => !i || v >= up[i - 1]) && up[up.length - 1] === 1);
  a.map.setGround(false);
  for (let i = 0; i < 4; i++) { a.now += 40; a.frame(); }
  const half = a.gl.terrain.exaggeration;
  assert.ok(half > 0.1 && half < 0.9);
  a.map.setGround(true);
  assert.ok(Math.abs(a.gl.terrain.exaggeration - half) < 1e-9, 'from where it was');
  a.sink();
  a.map.setGround(false);
  const down = a.sink();
  assert.ok(down.every((v, i) => !i || v <= down[i - 1]) && down[0] > 0.9);
  assert.deepEqual([a.map.hasTerrain(), a.map._groundSource, a.gl.terrain], [false, null, null]);
});

test('switched off and on again in one go the ground stays up', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  a.map.setGround(false);
  a.map.setGround(true);
  a.sink();
  for (let i = 0; i < 20; i++) { a.now += 40; a.frame(); }
  assert.deepEqual([a.map.hasTerrain(), a.gl.terrain.exaggeration], [true, 1]);
});

test('a map made flat while the ground is coming up or sinking has it whole the next time', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  for (const first of [false, true]) {
    a.map.setGround(first);
    a.now += 100; a.frame();
    a.map.setGround(true);
    a.tilt(0);
    a.now += 100; a.frame();
    a.tilt(40);
    assert.equal(a.gl.terrain.exaggeration, 1);
  }
});

test('the zoom a drag over hills leaves is the ground\'s, and goes with it; a zoom somebody asked for stays', () => {
  const a = standing(() => 0, 1), told = [];
  a.gl.on('zoomend', () => told.push(a.gl._zoom));
  a.map.setGround(true);
  a.tilt(40);
  const drag = hill => { a.hill = hill; a.gl.transform.recalculateZoomAndCenter(a.gl.terrain); a.gl.fire('moveend'); };
  drag(-0.13);
  drag(-0.04);
  assert.ok(Math.abs(a.map.getZoom() - 11.83) < 1e-9);
  assert.equal(a.map.flatZoom(), 12, 'what + and - count from');
  assert.equal(told.length, 2, 'and what grows with the map is told');
  a.tilt(10);
  assert.ok(a.map.getZoom() > 11.85 && a.map.getZoom() < 12);
  a.tilt(0);
  assert.equal(a.map.getZoom(), 12, 'flat it is whole again');
  a.tilt(40);
  assert.equal(a.map.getZoom(), 12, 'and the hill is forgotten');
  drag(0.2);
  a.gl._zoom = 9;
  a.gl.fire('move');
  a.tilt(0);
  assert.equal(a.map.getZoom(), 10, 'zoomed meanwhile: that counts');
});

test('zoomed by hand on hills the map counts from the chosen zoom: what the hills add is never taken for chosen', () => {
  const a = standing(() => 0, 1), gl = a.gl, tr = gl.transform, seen = [];
  // the engine's: its handlers' view of the camera, and a wheel that aims at the next quarter from what it is shown
  class View { get transform() { return this._map.transform; } get center() { return this._map.transform.center; } get zoom() { return this.transform.zoom; } }
  const view = Object.assign(new View(), { _map: gl });
  tr.applyConstrain = (at, zoom) => ({ zoom: Math.min(18, zoom) });
  gl.scrollZoom = { _tr: view, _delta: 0, renderFrame() {
    const e = this._tr.transform;
    if (this._delta) { const from = this._targetZoom === undefined ? e.zoom : this._targetZoom; assert.ok(Math.abs(Math.log2(e.scale || Math.pow(2, e.zoom)) - e.zoom) < 1e-9); this._targetZoom = e.applyConstrain(null, Math.round((from + this._delta) * 4) / 4).zoom; this._delta = 0; }
    seen.push(e.zoom);
    return { zoomDelta: this._targetZoom - e.zoom };
  } };
  a.map.setGround(true);
  a.tilt(40);
  const drag = hill => { a.hill = hill; tr.recalculateZoomAndCenter(gl.terrain); gl.fire('moveend'); };
  const turn = (notches, hill) => { gl.handlers = { _terrainMovement: true }; for (const by of notches) { gl.scrollZoom._delta = by; gl._zoom += gl.scrollZoom.renderFrame().zoomDelta; gl.fire('move'); }
    const during = a.map.flatZoom(); gl.scrollZoom._targetZoom = undefined; a.hill = hill; tr.recalculateZoomAndCenter(gl.terrain); gl.handlers = {}; gl.fire('moveend'); return during; };
  const start = gl._zoom;
  drag(-0.31);
  assert.ok(Math.abs(view.zoom - start) < 1e-9, 'a double click and the keys');
  assert.ok(Math.abs(turn([-0.25, -0.25], 0) - (start + 1 - 0.5)) < 1e-9, 'while it is zoomed');
  assert.ok(Math.abs(gl._zoom - (start - 0.81)) < 1e-9, 'the hills keep their share');
  assert.ok(Math.abs(a.map.flatZoom() - (start + 0.5)) < 1e-9);
  for (let i = 0; i < 20; i++) { drag(i % 2 ? 0.2 : -0.17); turn([i % 2 ? 0.25 : -0.25], 0.03); }
  assert.ok(Math.abs(a.map.flatZoom() - (start + 0.5)) < 1e-9, 'however often');
  // fingers: by as much as they zoomed
  gl.handlers = { _terrainMovement: true };
  gl._zoom += 0.4;
  gl.fire('move');
  a.hill = 0;
  tr.recalculateZoomAndCenter(gl.terrain);
  gl.handlers = {};
  gl.fire('moveend');
  assert.ok(Math.abs(a.map.flatZoom() - (start + 0.9)) < 1e-9);
  a.tilt(0);
  assert.ok(Math.abs(gl._zoom - (start - 0.1)) < 1e-9, 'flat it is the chosen one');
  assert.ok(Math.abs(view.zoom - gl._zoom) < 1e-9);
  // the ground taken off in the middle of a turn of the wheel: nothing of that turn is left for the next drag
  a.tilt(40);
  drag(0.3);
  gl.scrollZoom._delta = 0.25;
  gl._zoom += gl.scrollZoom.renderFrame().zoomDelta;
  a.tilt(0);
  gl.scrollZoom._targetZoom = undefined;
  a.tilt(40);
  const now = gl._zoom;
  drag(0.2);
  assert.ok(Math.abs(a.map.flatZoom() - 1 - now) < 1e-9);
});

test('a key, a double click and the buttons zoom from where the camera is, by as much as on a flat map; a move by none', () => {
  const a = standing(() => 0, 1), gl = a.gl, tr = gl.transform, asked = [];
  // the engine's glides: to a quarter of a zoom, frame by frame, ended by the next one
  Object.assign(gl, { _zoomSnap: 0.25, getZoomSnap: () => gl._zoomSnap, scrollZoom: { _tr: Object.create({ get zoom() { return 0; } }), renderFrame() {} } });
  gl.stop = () => { const end = gl._onEaseEnd; delete gl._onEaseEnd; if (end) end(); return gl; };
  gl.easeTo = function (o) {
    gl.stop();
    if (o.zoom !== undefined && gl._zoomSnap) o = Object.assign({}, o, { zoom: Math.round(o.zoom / gl._zoomSnap) * gl._zoomSnap });
    asked.push(o);
    const from = gl._zoom, to = o.zoom === undefined ? from : Math.min(gl._max, o.zoom);
    a.frame = k => { gl._zoom = from + (to - from) * k; gl.fire('move'); if (k === 1) gl.stop(); };
    gl._onEaseEnd = () => gl.fire('moveend');
    if (gl.atOnce) a.frame(1);
    return gl;
  };
  a.map.setGround(true);
  a.tilt(40);
  const start = gl._zoom, near = (x, y, what) => assert.ok(Math.abs(x - y) < 1e-9, what + ': ' + x + ' for ' + y), flat = () => a.map.flatZoom() - 1;
  const key = (o, data) => gl.easeTo(Object.assign({ duration: 300 }, o), data || { originalEvent: {} });
  a.hill = 2.62;
  tr.recalculateZoomAndCenter(gl.terrain);
  gl.fire('moveend');
  key({ zoom: flat() + 1 });
  a.frame(0.5);
  near(gl._zoom, start + 2.62 + 0.5, 'nearer, halfway');
  near(flat(), start + 0.5, 'and the chosen zoom with it');
  a.frame(1);
  near(gl._zoom, start + 3.62, 'nearer by one');
  assert.equal(flat(), start + 1);
  assert.equal(gl._zoomSnap, 0.25);
  // moved and turned, and again before that is over
  for (const o of [{ bearing: 15 }, { center: [0, 0] }]) { key(Object.assign({ zoom: flat() }, o)); a.frame(0.3); }
  assert.deepEqual(asked.slice(-2).map(o => 'zoom' in o), [false, false]);
  a.frame(1);
  near(gl._zoom, start + 3.62, 'no zoom');
  // quickly after another: from where the first one was, as on a flat map, which takes the next quarter
  key({ zoom: flat() + 1 });
  a.frame(0.3);
  key({ zoom: flat() + 1 });
  a.frame(1);
  near(flat(), start + 2.25, 'chosen');
  near(gl._zoom, start + 2.25 + 2.62, 'the hills keep their share');
  // the buttons go to a whole level, and nobody has to see it move
  gl.atOnce = true;
  a.map.zoomOut();
  assert.equal(a.map.flatZoom(), Math.ceil(start + 1 + 2.25) - 1);
  near(gl._zoom - flat(), 2.62, 'at once');
  // the app's own flights, and a map let go of, say where the camera goes
  gl.easeTo({ zoom: 9 });
  assert.deepEqual([gl._zoom, flat()], [9, 9]);
  a.hill = 0.4;
  tr.recalculateZoomAndCenter(gl.terrain);
  gl.easeTo({ zoom: 9.5, freezeElevation: true }, { originalEvent: {} });
  assert.equal(gl._zoom, 9.5);
});

test('fingers let go in motion: the glide goes to a quarter of the chosen zoom, onward, and the hills keep their share', () => {
  const a = standing(() => 0, 1), gl = a.gl, tr = gl.transform, round = [];
  Object.assign(gl, { _zoomSnap: 0.25, getZoomSnap: () => gl._zoomSnap, scrollZoom: { _tr: Object.create({ get zoom() { return 0; } }), renderFrame() {} } });
  gl.easeTo = o => { round.push(o); gl._apply(o); gl.fire('move'); };
  // the engine's: as far again as the fingers would have gone, and on to the next quarter
  gl.handlers = { _inertia: { _onMoveEnd: by => {
    if (by === null) return undefined;
    if (!by) return { center: [0, 0], duration: 300 };
    const to = gl._zoom + by, s = gl._zoomSnap;
    return { zoom: s ? (by > 0 ? Math.ceil(to / s - 1e-9) : Math.floor(to / s + 1e-9)) * s : to, duration: 300 };
  } } };
  const fling = by => { const o = gl.handlers._inertia._onMoveEnd(by); if (o) gl.easeTo(Object.assign(o, { freezeElevation: true }), { originalEvent: {} }); gl.fire('moveend'); return [Math.round(gl._zoom * 1e6) / 1e6, Math.round((a.map.flatZoom() - 1) * 1e6) / 1e6]; };
  a.map.setGround(true);
  a.tilt(40);
  assert.deepEqual(fling(0.1), [11.25, 11.25], 'no hills: the engine\'s own');
  a.hill = 0.47;
  tr.recalculateZoomAndCenter(gl.terrain);
  gl.fire('moveend');
  assert.deepEqual(fling(0.3), [12.22, 11.75]);
  assert.deepEqual(fling(-0.3), [11.72, 11.25]);
  assert.deepEqual(fling(0.25), [11.97, 11.5], 'a quarter reached is a quarter');
  assert.deepEqual([round[round.length - 1].duration, round[round.length - 1].freezeElevation, gl._zoomSnap], [300, true, 0.25], 'glides as it would');
  const count = round.length;
  assert.deepEqual(fling(0), [11.97, 11.5], 'only moved');
  assert.equal('zoom' in round[count], false);
  assert.deepEqual(fling(null), [11.97, 11.5], 'held still before');
  assert.equal(round.length, count + 1);
});

test('at the greatest zoom the hills let go of what the camera cannot show, and the way back begins at once', () => {
  const a = standing(() => 0, 1), gl = a.gl, tr = gl.transform;
  Object.assign(gl, { _zoomSnap: 0.25, getZoomSnap: () => gl._zoomSnap, scrollZoom: { _tr: Object.create({ get zoom() { return 0; } }), renderFrame() {} } });
  gl.easeTo = o => { gl._apply(o); gl.fire('move'); };
  gl._max = 13;
  Object.getPrototypeOf(tr).setZoom = v => { gl._zoom = Math.min(gl._max, v); };
  a.map.setGround(true);
  a.tilt(40);
  a.hill = 0.7;
  tr.recalculateZoomAndCenter(gl.terrain);
  gl.fire('moveend');
  const seen = [];
  a.map._zoomLimits.max = 13;
  for (const act of ['zoomIn', 'zoomIn', 'zoomIn', 'zoomOut', 'zoomOut']) { a.map[act](); gl.fire('moveend'); seen.push([+gl._zoom.toFixed(3), a.map.flatZoom() - 1]); }
  assert.deepEqual(seen, [[12.7, 12], [13, 13], [13, 13], [12, 12], [11, 11]]);
});

test('a graphics context lost in the middle of a zoom keeps the zoom it had, and the hills their share', () => {
  const a = standing(() => 0, 1), gl = a.gl;
  a.map.setGround(true);
  a.tilt(40);
  const start = gl._zoom;
  a.map.setGroundZoom(start + 1 + 1.5);
  gl.handlers = { _terrainMovement: true };
  gl._zoom += 0.4;
  gl.fire('move');
  gl.lose();
  assert.equal(gl.handlers._terrainMovement, false, 'nothing is reckoned from ground that is gone');
  assert.ok(Math.abs(a.map.flatZoom() - (start + 1.4)) < 1e-9, 'saved meanwhile it is right too');
  gl.back();
  assert.equal(a.map.hasTerrain(), true);
  assert.ok(Math.abs(gl._zoom - (start + 1.9)) < 1e-9);
  assert.ok(Math.abs(a.map.flatZoom() - (start + 1.4)) < 1e-9);
  // a glide goes on without the context, and the chosen zoom with it
  const share = gl._zoom + 1 - a.map.flatZoom(), from = gl._zoom;
  a.map._groundEase = { from: start + 0.4, to: start + 1, at: from, end: from + 0.6, running: gl._onEaseEnd = () => {} };
  gl.lose();
  gl._zoom = from + 0.6;
  gl.fire('move');
  delete gl._onEaseEnd;
  gl.back();
  assert.ok(Math.abs(a.map.flatZoom() - (start + 2)) < 1e-9);
  assert.ok(Math.abs(gl._zoom + 1 - a.map.flatZoom() - share) < 1e-9);
  // switched off while it is away: the flat map has the chosen zoom
  gl.lose();
  a.map.setGround(false);
  gl.back();
  assert.equal(a.map.hasTerrain(), false);
  assert.ok(Math.abs(gl._zoom - (start + 1)) < 1e-9);
});

test('what is laid out on the ground is told when it rests, and the floor under it lies only while it stands', async () => {
  const a = standing(() => 0, 1), told = [], floor = () => a.map.engineLayers().indexOf('mb-ground-floor');
  a.map.on('groundrest', () => told.push(1));
  a.map.setGround(true);
  a.tilt(40);
  assert.equal(floor(), 0, 'under everything');
  a.map.setGround(false);
  a.map.setGround(true);
  assert.equal(told.length, 0);
  a.sink();
  for (let i = 0; i < 20; i++) { a.now += 40; a.frame(); }
  await a.tick(200);
  assert.equal(told.length, 1);
  const { tile, come, run } = late(a);
  come(tile(11)); come(tile(11));
  await a.tick(150);
  assert.equal(told.length, 1, 'not while it rises');
  run(400);
  await a.tick(150);
  assert.equal(told.length, 2);
  a.over = tile(10);
  come(tile(11));
  await a.tick(150);
  assert.equal(told.length, 3, 'a finer tile in place of a coarse one');
  a.tilt(0);
  assert.equal(floor(), -1);
  // switched off while the graphics context is lost
  a.tilt(40);
  assert.equal(floor(), 0);
  a.gl.fire('webglcontextlost');
  a.map.setGround(false);
  a.gl.fire('style.load');
  assert.deepEqual([a.map.hasTerrain(), floor()], [false, -1]);
});

test('come back to, ground the engine still has is told of too, once a frame has picked it', async () => {
  const a = standing(() => 0, 1), told = [];
  a.map.on('groundrest', () => told.push(1));
  a.gl.fire('moveend');
  a.gl.fire('render');
  await a.tick(200);
  assert.equal(told.length, 0, 'a flat map has nothing to tell');
  a.map.setGround(true);
  a.tilt(40);
  await a.tick(200);
  assert.equal(told.length, 0, 'not before the frame');
  a.gl.fire('render');
  await a.tick(200);
  a.gl.fire('render');
  await a.tick(200);
  assert.equal(told.length, 1, 'and once for a movement, however many frames follow');
});

test('the graphics context lost under what is held: the new ground does not wait for it to be let go', async () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  a.map.holdGround(true);
  a.stored.set('11/7/7', TILE);
  let out = false;
  const tile = a.tile(11, 7, 7).then(() => { out = true; });
  await a.tick(20);
  const waited = !out;
  a.gl.fire('webglcontextlost');
  await tile;
  assert.deepEqual([waited, out], [true, true]);
  a.map.holdGround(false);
});

test('the zoom of a view saved on hills comes back with the ground, and goes with it', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  a.map.setGroundZoom(12.3);
  assert.ok(Math.abs(a.map.getZoom() - 12.3) < 1e-9, 'where it stands already');
  assert.equal(a.map.flatZoom(), 12);
  a.tilt(0);
  assert.equal(a.map.getZoom(), 12);
  // a project opened: the ground comes after the view
  const b = standing(() => 0, 1);
  b.gl._pitch = 50;
  b.map.setGroundZoom(11.8);
  assert.equal(b.map.getZoom(), 12);
  b.map.setGround(true);
  b.sink();
  assert.deepEqual([Math.round(b.map.getZoom() * 1e6) / 1e6, b.map.flatZoom()], [11.8, 12]);
});

test('a tile the engine is about to give a new texture hands back the one it has', () => {
  const a = standing(() => 0, 1), handed = [], tile = { demTexture: 'old', needsTerrainPrepare: true, clearTextures(p) { handed.push([this.demTexture, p]); this.demTexture = null; } };
  const real = a.gl.setTerrain;
  a.gl.setTerrain = o => { real(o); if (o) Object.assign(a.gl.terrain, { painter: 'painter', getTerrainData(id) { if (!tile.demTexture || tile.needsTerrainPrepare) tile.demTexture = 'new'; tile.needsTerrainPrepare = false; return { id }; } }); if (o) a.gl.terrain.tileManager.getSourceTile = () => tile; };
  a.map.setGround(true);
  a.tilt(40);
  assert.equal(a.gl.terrain.getTerrainData('id').id, 'id');
  assert.deepEqual([handed, tile.demTexture], [[['old', 'painter']], 'new']);
  a.gl.terrain.getTerrainData('id');
  assert.equal(handed.length, 1, 'and only then');
});

test('heights that arrive while something is held on the ground are let in when it is let go', async () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  await a.refuse(11, 1, 1);
  a.map.holdGround(true);
  await a.tick(200);
  assert.deepEqual([a.asked, a.refreshed], [['11/1/1'], []], 'it came, and waits');
  a.stored.set('11/7/7', TILE);
  let given = false;
  const from = a.tile(11, 7, 7).then(() => { given = true; });
  await a.tick(50);
  assert.equal(given, false, 'and so does one of this device');
  a.map.holdGround(false);
  await from;
  assert.deepEqual([given, a.refreshed], [true, ['11/1/1']]);
  a.tilt(0);
  a.map.holdGround(true);
  assert.ok((await a.tile(11, 7, 7)).data, 'on a flat map nothing waits');
  a.map.holdGround(false);
});

test('each lets go of the ground for itself only: heights wait until the last one has', async () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  a.stored.set('11/7/7', TILE);
  let given = false;
  a.map.holdGround(true, 'scale');
  a.map.holdGround(true, 'edit');
  a.map.holdGround(true, 'edit');
  const from = a.tile(11, 7, 7).then(() => { given = true; });
  for (const who of ['draw', 'edit']) { a.map.holdGround(false, who); await a.tick(50); assert.equal(given, false, who); }
  a.map.holdGround(false, 'scale');
  await from;
  assert.equal(given, true);
});

// A tile of the engine's own, and what it is given when its heights are here. `over`: the coarser one it has meanwhile.
function late(a) {
  a.gl.terrain.tileManager.findTileInCaches = key => a.over && a.over.tileID.key === key ? a.over : undefined;
  const tile = z => ({ dem: {}, tileID: { overscaledZ: z, key: 'k' + z, scaledTo: to => ({ key: 'k' + to }) } });
  const come = t => a.gl.fire('data', { sourceId: a.map._groundSource, tile: t });
  const share = t => a.map._ground.risen(t);
  const run = ms => { for (const end = a.now + ms; a.now < end;) { a.now += 20; a.frame(); } };
  return { tile, come, share, run };
}

test('heights that come late rise from the level ground there was, and only once', () => {
  const a = standing(() => 0, 1);
  a.map.setGround(true);
  a.tilt(40);
  const { tile, come, share, run } = late(a), one = tile(11);
  come(one);
  assert.equal(share(one), 0);
  assert.equal(a.map.reliefLoading(), 1, 'a picture waits for it');
  let last = 0;
  while (a.map._ground.rising()) { run(20); assert.ok(share(one) >= last && share(one) - last < 0.2); last = share(one); }
  assert.deepEqual([last, a.map.reliefLoading()], [1, 0]);
  come(one);
  assert.equal(share(one), 1, 'told of again it stays');
  // where a coarser one stood in for it, it takes over at once; while that one rises, at the height it has got to
  a.over = one;
  const finer = tile(12);
  come(finer);
  assert.equal(share(finer), 1);
  a.over = null;
  const coarse = tile(10);
  come(coarse);
  run(140);
  a.over = coarse;
  const fine = tile(11);
  come(fine);
  assert.ok(share(coarse) > 0.2 && share(fine) === share(coarse));
  // something is taken hold of: the ground is where it will be, before the pointer is read
  a.map.holdGround(true);
  assert.deepEqual([share(coarse), share(fine)], [1, 1]);
  a.map.holdGround(false);
  a.over = null;
  a.context.document.hidden = true;
  const unseen = tile(11);
  come(unseen);
  assert.equal(share(unseen), 1, 'nobody is looking');
});

test('what a tile has risen to is what is drawn and what is read', () => {
  const a = standing(() => 0, 1), t = { u_terrain_exaggeration: 1 };
  a.engineTerrain = { getTerrainData: () => Object.assign({}, t), getElevation(id) { this.getTerrainData(id); return 800; } }; // (the engine's asks for the tile's data on its way, too)
  a.map.setGround(true);
  a.tilt(40);
  const { tile, share, run } = late(a);
  t.tile = tile(11);
  assert.equal(a.gl.terrain.getElevation('id', 0, 0, 1), 0, 'also before the engine says that it is here');
  run(140);
  const s = share(t.tile), terrain = a.gl.terrain;
  assert.ok(s > 0.2 && s < 0.8);
  assert.deepEqual([terrain.getTerrainData('id').u_terrain_exaggeration, terrain.getElevation('id', 0, 0, 1)], [s, 800 * s]);
  run(400);
  assert.deepEqual([terrain.getTerrainData('id').u_terrain_exaggeration, terrain.getElevation('id', 0, 0, 1)], [1, 800]);
});

// The engine's insides the ground is read from: another version of it that names one of them otherwise is found here.
test('every inside of the engine that is used is in the vendored engine', () => {
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  for (const has of ['get zoom(){return this.transform.zoom}', 'this._tr=new tb(e)', 'const e=this._tr.transform;', 'e.applyConstrain(e.getCameraLngLat(),', '"number"!=typeof this._targetZoom?e.scale:', 'delete this._targetZoom', 'zoomDelta:n-e.zoom', 'getRenderableTiles(){', 'getMinMaxElevation(', 'getElevation(', 'getElevationForLngLatZoom(', 'getElevationForLngLat(', 'locationToScreenPoint(e,t)', 'screenPointToMercatorCoordinateAtZ(',
    'terrainFacilitator', 'depthDirty', 'this._elevationFreeze=!0', '_terrainMovement', 'freezeElevation', 'this._easeOptions', '_requestedCameraState', 'setElevation(e)', 'get tileZoom()', 'this.exaggeration=', 'recalculateZoomAndCenter(this.terrain)', 'getTerrainData(e){', 'getSourceTile(e,!0)', 'clearTextures(e){', 'needsTerrainPrepare', 'findTileInCaches(e){', 'this.deltaZoom=1', 'u_terrain_exaggeration:this.exaggeration', 'tile:r}}', '_getOverscaledTileIDFromLngLatZoom(e,t){', '_updateElevation(e){', '_elevateCameraIfInsideTerrain(e){', 'this._easeFrameId', 'easeTo(e,t){this._stop(!1,e.easeId),"zoom"in', 'this._zoomSnap&&(e.zoom=Ce(e.zoom,this._zoomSnap))', 'getZoomSnap(){return this._zoomSnap}', 'const e=this._onEaseEnd;delete this._onEaseEnd,', 'this._onEaseEnd=t', '_onMoveEnd(e){', 'this._inertia._onMoveEnd(', 'r.zoom=Ce(this._map.transform.zoom+e.amount,this._map.getZoomSnap(),e.amount)', '{duration:300,zoom:Ce(this._tr.zoom+', ',{originalEvent:e}', 'recalculateZoomAndCenter(this._map.terrain)']) assert.ok(engine.includes(has), has);
});

/* ---------------------------------------------------------------- the switch, the credit, the project */

function app() {
  const credits = [], shaded = [], stood = [], cameras = [], listeners = {}, box = { innerHTML: '', ticks: {}, querySelector: q => ({ addEventListener: (t, fn) => { box.ticks[q] = fn; }, focus() {} }) };
  const kit = { featureGroup: () => ({ options: {}, addTo() { return this; }, eachLayer() {}, hasLayer: () => false }), latLng: (a, b) => ({ lat: a, lng: b }), latLngBounds: () => ({ isValid: () => false }) };
  const ctx = { console: { warn() {}, log() {}, error() {} }, Math, Date, JSON, Object, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    window: { MB: { kit }, addEventListener: (t, fn) => { listeners[t] = fn; } },
    document: { activeElement: null, getElementById: id => (id === 'terrainSection' ? box : null), createElement: () => ({ style: {}, appendChild() {} }) } };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/project.js', 'js/terrainui.js']) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB, saves = [];
  Object.assign(MB, { defaultStyle: {}, defaultMeasureStyle: {},
    APP: { name: 'GenGIS', version: 'test' }, settings: { providers: [], dataServices: [], keys: {} }, saveSettings() {}, getProvider: () => null, dataCatalog: [], setBasemap() {},
    autosave: () => saves.push(1), multi: new Set(), selected: null, toast() {}, featureLayers: {}, flushEdits: () => false,
    currentStyle: {}, measureStyle: {}, features: { draft: () => null, settleDraft() {}, leaveText() {}, rebuild: fn => fn() }, applyZOrder() {}, dropFromSelection() {},
    clearAll() { MB.state.layers = []; MB.groups = {}; MB.state.activeLayerId = null; },
    map: { getCenter: () => ({ lat: 1, lng: 2 }), getZoom: () => 5, getMinZoom: () => 1, getMaxZoom: () => 19, setView() {}, setRelief: on => shaded.push(on), setGround: on => stood.push(on), getPitch: () => (cameras.length ? cameras[cameras.length - 1].pitch : 0), setCamera: c => cameras.push(c), refreshRelief: () => shaded.push('again'),
      attributionControl: { addAttribution: t => credits.push('+' + t), removeAttribution: t => credits.push('-' + t) } }
  });
  MB.newProject();
  MB.terrain.init();
  saves.length = 0;
  return { MB, credits, shaded, stood, cameras, saves, box, listeners };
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
  for (const terrain of [undefined, null, true, 'on', [], { relief: 'true' }, { relief: 1 }, { relief: { a: 1 } }, { relief: false, threeD: 'yes' }]) {
    assert.equal(reopen(a, Object.assign({}, p, { terrain })), false, JSON.stringify(terrain));
    assert.equal('terrain' in a.MB.serializeProject(), false);
  }
});

test('the map\'s own zoom is saved beside the chosen one in 3D only, and taken from a file only where it can be one', () => {
  const a = app(), set = [];
  a.MB.map.setGroundZoom = z => set.push(z);
  a.MB.map.setCamera = () => {};
  a.MB.chosenZoom = () => 5;
  a.MB.map.getZoom = () => 5.02;
  assert.equal('groundZoom' in a.MB.serializeProject().view, false);
  a.MB.terrain.setThreeD(true);
  const p = plain(a.MB.serializeProject());
  assert.deepEqual([p.view.zoom, p.view.groundZoom], [5, 5.02]);
  assert.equal(plain(a.MB.projectForFile(p)).view.groundZoom, 5.02);
  const open = (view, terrain) => { set.length = 0; a.MB.loadProject(plain(Object.assign({}, p, { view: Object.assign({}, p.view, { pitch: 50 }, view) }, terrain))); return set.length; };
  assert.equal(open({}), 1);
  assert.deepEqual(set, [5.02]);
  for (const [zoom, groundZoom, what] of [[17, 18.36, 'a hill close before the middle'], [14, 18.118, 'a mountainside'], [15.25, 12.85, 'a valley'], [5, 1, 'the shallowest'], [5, 19, 'the deepest']]) {
    assert.equal(open({ zoom, groundZoom }), 1, what);
    assert.deepEqual(set, [groundZoom]);
  }
  for (const view of [{ groundZoom: '5.02' }, { groundZoom: null }, { groundZoom: 40 }, { groundZoom: 19.01 }, { groundZoom: 0.99 }, { groundZoom: -5 }, { pitch: 0 }, { zoom: 'x' }]) assert.equal(open(view), 0, JSON.stringify(view));
  assert.equal(open({}, { terrain: { relief: true } }), 0, 'nor without 3D');
});

test('the chosen zoom is a whole one also after the reckoning: what is shown from 14 on is there at 14', () => {
  const { MB } = app();
  for (const [is, zoom] of [[13.999999999999998, 14], [15.250000000000002, 15.25], [12.4, 12.4], [15.893856189774723, 15.893856]]) {
    MB.map.flatZoom = undefined;
    MB.map.getZoom = () => is;
    assert.equal(MB.chosenZoom(), zoom);
    MB.map.getZoom = () => is + 2;
    MB.map.flatZoom = () => is;
    assert.equal(MB.chosenZoom(), zoom);
    assert.equal(MB.serializeProject().view.zoom, zoom, 'and saved');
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
  assert.match(a.credits[0], /^\+Terrain: .*mapterhorn\.com\/attribution.*Mapterhorn<\/a>, Copernicus GLO-30$/);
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
  a.box.ticks['#setRelief']({ target: { checked: false } });
  assert.equal(a.MB.terrain.relief, false);
  a.listeners.online();
  assert.equal(a.shaded[a.shaded.length - 1], 'again', 'back online: tiles that did not come are asked for again');
});

test('3D terrain is a switch of its own: saved beside relief, and switched on it tilts a flat map', () => {
  const a = app();
  a.MB.terrain.setThreeD(true);
  assert.deepEqual(plain(a.MB.serializeProject()).terrain, { threeD: true });
  assert.deepEqual([a.stood[a.stood.length - 1], a.cameras.map(c => c.pitch)], [true, [50]]);
  a.MB.terrain.renderSection();
  assert.match(a.box.innerHTML, /id="setThreeD"[^>]* checked> 3D terrain/);
  a.MB.terrain.setRelief(true);
  const p = plain(a.MB.serializeProject());
  assert.deepEqual(p.terrain, { relief: true, threeD: true });
  a.box.ticks['#setThreeD']({ target: { checked: false } });
  assert.deepEqual([a.MB.terrain.relief, a.MB.terrain.threeD, a.credits.length], [true, false, 1], 'and the credit stays for the other');
  a.cameras.length = 0;
  reopen(a, p);
  assert.deepEqual([a.MB.terrain.threeD, a.stood[a.stood.length - 1], a.cameras.filter(c => c.pitch)], [true, true, []], 'an opened project keeps the camera it was saved with');
  a.cameras.splice(0, Infinity, { pitch: 30 });
  a.MB.terrain.setThreeD(true);
  assert.deepEqual(a.cameras, [{ pitch: 30 }], 'a tilted map is left as it is');
});
