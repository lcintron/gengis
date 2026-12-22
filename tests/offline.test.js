'use strict';
// Offline areas and the tile preload (js/offline.js, js/tiles.js) against the addresses the map really asks for.
// Everything they do goes through MB.tileAddress, which works an address out of a base map as plain data
// (MB.baseMapSpec, js/store.js) - so this test holds that module to tests/fixtures/tiles/urls.json, the addresses
// recorded from the running app and worked out a second time from plain arithmetic in tests/parity.test.js, and then
// holds a download, a delete and a preload to the same arithmetic written out again here by hand.
//
// The real modules run in a sandbox with a map library that records instead of drawing (as tests/parity.test.js), a
// Cache Storage of plain Maps, and the fixture providers as the device's own. WMS is left out: its tile addresses
// carry a box of ground that comes out of the library's own floating-point projection, so the app asks the live
// layer for them (js/tiles.js, urlsAt) and there is nothing to work out here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const tilesJson = f => JSON.parse(read(path.join('tests', 'fixtures', 'tiles', f)));

const PROVIDERS = tilesJson('providers.json').providers;
const URLS = tilesJson('urls.json');
const providerOf = key => (key.startsWith('custom:') ? PROVIDERS.find(p => 'custom:' + p.id === key) : null);
const CACHE = 'map-builder-offline';

/* ---------------------------------------------------------------- the arithmetic, by hand
 * The same slippy-map arithmetic every tile server states, written out here so the modules are measured against
 * something and not against themselves. */

const RAD = Math.PI / 180;
// Which tile of the 256 px grid at level g a point falls in, and the corners of one tile in degrees.
const tileOf = (lat, lng, g) => ({
  x: Math.floor((lng + 180) / 360 * 2 ** g),
  y: Math.floor((1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2 * 2 ** g)
});
const lngAt = (x, g) => x / 2 ** g * 360 - 180;
const latAt = (y, g) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** g))) / RAD;
// A box of ground well inside one tile: the middle half of it, so no rounding can reach a neighbor.
const insideTile = t => [[latAt(t.y + 0.75, t.z), lngAt(t.x + 0.25, t.z)], [latAt(t.y + 0.25, t.z), lngAt(t.x + 0.75, t.z)]];
// The columns and rows of level g a box [[S, W], [N, E]] covers.
function rangeOf(box, g) {
  const clamp = v => Math.max(0, Math.min(2 ** g - 1, v));
  const sw = tileOf(box[0][0], box[0][1], g), ne = tileOf(box[1][0], box[1][1], g);
  return { x0: clamp(sw.x), x1: clamp(ne.x), y0: clamp(ne.y), y1: clamp(sw.y) };
}
function quadkeyOf(x, y, z) {
  let q = '';
  for (let i = z; i > 0; i--) { const m = 1 << (i - 1); q += ((x & m) ? 1 : 0) + ((y & m) ? 2 : 0); }
  return q;
}
// The subdomains of a provider: a list where it is written as one, otherwise the letters of the word.
const subsOf = s => (/[\s,]/.test(String(s || '').trim()) ? String(s).trim().split(/[\s,]+/) : String(s || 'abc').split(''));
// One tile's address from a template, filled in by hand.
function addressOf(template, t, subs, retina, key, tms) {
  const south = 2 ** t.z - 1 - t.y;
  return String(template)
    .replace(/\{key\}/g, encodeURIComponent(key || ''))
    .replace(/\{s\}/g, subs[(t.x + t.y) % subs.length])
    .replace(/\{q\}/g, quadkeyOf(t.x, t.y, t.z))
    .replace(/\{z\}/g, String(t.z))
    .replace(/\{x\}/g, String(t.x))
    .replace(/\{y\}/g, String(tms ? south : t.y))
    .replace(/\{-y\}/g, String(south))
    .replace(/\{r\}/g, retina ? '@2x' : '');
}
// Every address a provider is asked for a box of ground by, over map zooms zMin to zMax. A 512 px provider's tiles
// are the grid one level up, addressed with that level.
function addressesOf(p, box, zMin, zMax, retina) {
  const out = [];
  for (let z = zMin; z <= zMax; z++) {
    const g = +p.tileSize === 512 ? z - 1 : z;
    if (g < 0) continue;
    const r = rangeOf(box, g);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
      out.push(addressOf(p.url, { x, y, z: g }, subsOf(p.subdomains), retina, p.key, p.tms));
    }
  }
  return out;
}
const sorted = a => Array.from(a).slice().sort();
// The modules run in a sandbox of their own, so what they hand back is compared by its contents.
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------------------------------------------------------------- the app in a sandbox */

// A map library that records what it is asked to make, with boxes of ground real enough for what the modules read
// off them (their corners, and the share of itself a preload shrinks the view by).
function fakeLibrary() {
  const latLng = (lat, lng) => ({ lat, lng });
  function bounds(raw) {
    const s = raw[0][0], w = raw[0][1], n = raw[1][0], e = raw[1][1];
    return {
      isValid: () => true, __bounds: raw,
      getSouth: () => s, getWest: () => w, getNorth: () => n, getEast: () => e,
      getSouthWest: () => latLng(s, w), getNorthEast: () => latLng(n, e),
      toBBoxString: () => [w, s, e, n].join(','),
      // as the library's own pad(): a share of the box's own size added on every side (a negative one shrinks it)
      pad: r => bounds([[s - Math.abs(s - n) * r, w - Math.abs(w - e) * r], [n + Math.abs(s - n) * r, e + Math.abs(w - e) * r]])
    };
  }
  const layer = (kind, url, options) => ({ kind, url, options, setParams() { return this; } });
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
  return {
    tileLayer, latLng, latLngBounds: raw => (raw && raw.__bounds ? raw : bounds(raw)),
    CRS: { EPSG4326: '<EPSG:4326>' }, Browser: { retina: false },
    Util: { template: (s, d) => s.replace(/\{ *([\w_ -]+) *\}/g, (m, k) => d[k]) },
    TileLayer: Object.assign(function () {}, { prototype: { initialize() {} }, extend, WMS: { prototype: { options: {} } } })
  };
}

// Cache Storage as plain Maps, so a test can read every key a download stored.
function fakeCaches() {
  const stores = new Map();
  return {
    stores,
    keysOf: name => Array.from((stores.get(name) || new Map()).keys()),
    api: {
      open: async name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const m = stores.get(name);
        return {
          match: async url => m.get(String(url)),
          put: async (url, res) => { m.set(String(url), res); },
          delete: async url => m.delete(String(url)),
          keys: async () => Array.from(m.keys()).map(u => ({ url: u }))
        };
      },
      delete: async name => stores.delete(name)
    }
  };
}

function offlineApp() {
  const L = fakeLibrary();
  const cache = fakeCaches();
  const ls = new Map();
  const fetched = [];
  const view = { zoom: 12, bounds: [[40.6, -74.1], [40.8, -73.9]] };
  const node = () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, setAttribute() {}, appendChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], innerHTML: '', textContent: '' });
  const map = {
    getZoom: () => view.zoom, getBounds: () => L.latLngBounds(view.bounds),
    on() {}, off() {}, hasLayer: () => false, addLayer() {}, removeLayer() {}
  };
  const fetch = async url => { fetched.push(String(url)); return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => new ArrayBuffer(16), body: null }; };
  const ctx = {
    window: {}, L, Math, Date, JSON, Promise, URL, URLSearchParams, Response, AbortController, AbortSignal,
    console: { warn() {}, log() {}, error() {} },
    document: { createElement: node, getElementById: () => null, body: { appendChild() {} }, addEventListener() {} },
    navigator: { onLine: true, storage: {} },
    localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) },
    caches: cache.api, fetch,
    location: { protocol: 'https:' },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}
  };
  ctx.window.caches = cache.api;
  ctx.window.L = L;
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/mapsources.js', 'js/tiles.js', 'js/offline.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  const MB = ctx.window.MB;
  const providers = JSON.parse(JSON.stringify(PROVIDERS)); // this app's own copy: a test may add to it
  MB.settings = { providers, keys: {}, prefetchTiles: 'on' };
  MB.getProvider = id => providers.find(p => p.id === id);
  MB.map = map;
  MB.offline.init();
  // the base map on screen, as MB.setBasemap leaves it (no drawing is needed for an address)
  const use = key => { MB.state.basemap = key; MB.baseLayer = MB.buildBaseLayer(key); };
  use('esriSat');
  return { MB, L, cache, view, fetched, use, providers, storage: ls, cached: () => cache.keysOf(CACHE) };
}

/* ---------------------------------------------------------------- the addresses */

test('every base map\'s addresses are the ones it is pinned asking for, at both pixel densities', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  let checked = 0;
  for (const dpr of ['dpr1', 'dpr2']) {
    A.retina = () => dpr === 'dpr2';
    for (const key of Object.keys(URLS[dpr])) {
      const p = providerOf(key);
      if (p && p.type === 'wms') continue; // (its box of ground is the library's own arithmetic: urlsAt asks the layer)
      const spec = A.spec(key);
      assert.ok(spec, key + ': a spec');
      URLS[dpr][key].forEach(c => {
        const where = `${dpr} ${key} at ${c.zoom}`;
        // the level the address names, the addresses themselves, and the tile a box inside that tile lands on
        assert.equal(A.level(spec, c.zoomAt), c.tile.z, where + ': the level the address names');
        assert.deepEqual(plain(A.urlsAt(spec, c.tile.x, c.tile.y, c.tile.z)), c.urls, where + ': the addresses');
        assert.deepEqual(plain(A.range(spec, insideTile(c.tile), c.zoomAt)), { z: c.tile.z, x0: c.tile.x, x1: c.tile.x, y0: c.tile.y, y1: c.tile.y },
          where + ': the tile a box inside it covers');
        checked += c.urls.length;
      });
    }
  }
  // every non-WMS base map, at every pinned place, at both densities, and the blended source's second layer
  assert.equal(checked, 110, 'addresses checked against the pinned ones');
});

test('a tile count is the number of addresses, and a 512 px provider counts the level below', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  const box = [[40.6, -74.1], [40.8, -73.9]];
  for (const key of ['custom:letters', 'custom:big512', 'custom:blend']) {
    const spec = A.spec(key);
    assert.equal(A.count(spec, box, 10, 13), Array.from(A.urls(spec, box, 10, 13)).length, key + ': the count is what is stored');
  }
  // a 512 px provider's tiles at zoom z are a 256 px provider's at z - 1 over the same ground: a quarter as many
  const big = A.spec('custom:big512'), plain = A.spec('custom:letters');
  for (let z = 8; z <= 14; z++) {
    assert.equal(A.count(big, box, z, z), A.count(plain, box, z - 1, z - 1), 'zoom ' + z + ': 512 px tiles are the level below');
  }
  assert.ok(A.count(plain, box, 12, 12) > 3 * A.count(big, box, 12, 12), 'and there are far fewer of them');
  // below the first level of the world there is nothing to ask for
  assert.equal(A.range(big, box, 0), null);
  assert.equal(A.count(big, box, 0, 0), 0);
});

test('an odd provider definition is addressed the way the map itself would request it', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  const box = [[40.6, -74.1], [40.8, -73.9]];

  // a key that is a name of Object's own answers a spec with no address template: there is nothing to download
  assert.equal(A.can(A.spec('constructor')), false, 'no address template, nothing to ask for');
  assert.equal(app.MB.offline.areaUrls({ basemap: 'constructor', bounds: box, zMin: 10, zMax: 10 }), null);

  // every option is a value the template can name, as the library's own filling does it
  const opt = A.spec('custom:letters');
  opt.url = 'https://tiles.example.com/plain/{z}/{x}/{y}.png?m={maxZoom}';
  assert.deepEqual(plain(A.urlsAt(opt, 1, 2, 3)), ['https://tiles.example.com/plain/3/1/2.png?m=19']);
  // and a placeholder nothing answers is an error, not an address with a hole in it
  const bad = A.spec('custom:letters');
  bad.url = 'https://tiles.example.com/plain/{z}/{x}/{nope}.png';
  assert.throws(() => A.urlsAt(bad, 1, 2, 3), /No value provided/);

  // a quadkey provider's rows are never counted from the south: the class that draws one ignores tms
  const quad = A.spec('custom:quad'), flipped = A.spec('custom:quad');
  quad.url = flipped.url = 'https://q.example.com/{z}/{x}/{y}/{q}.jpeg';
  flipped.options.tms = true;
  assert.deepEqual(plain(A.urlsAt(flipped, 1, 2, 3)), plain(A.urlsAt(quad, 1, 2, 3)));
  assert.ok(plain(A.urlsAt(quad, 1, 2, 3))[0].includes('/3/1/2/'), 'the row as it stands');

  // a blended sublayer that names no zoom range (a definition out of a project file) is drawn at every level by the
  // map, so it is asked for at every level here too
  const blend = A.spec('custom:blend');
  delete blend.sublayers[1].minZoom;
  delete blend.sublayers[1].maxZoom;
  assert.equal(A.urlsAt(blend, 1, 2, 3).length, 2, 'both sublayers, at a level the second one names no range for');
  assert.equal(A.count(blend, box, 3, 3), 2 * A.count(A.spec('custom:letters'), box, 3, 3));
});

/* ---------------------------------------------------------------- downloading and deleting */

const DOWNLOAD = { bounds: [[40.6, -74.1], [40.75, -73.95]], zMin: 10, zMax: 13 };

for (const key of ['custom:tms', 'custom:big512']) {
  test(`a download of ${key} stores the addresses the map asks for, and deleting it empties the cache`, async () => {
    const app = offlineApp();
    app.use(key);
    const want = addressesOf(providerOf(key), DOWNLOAD.bounds, DOWNLOAD.zMin, DOWNLOAD.zMax, false);
    const job = await app.MB.offline.download(Object.assign({ name: 'Area' }, DOWNLOAD));
    assert.equal(job.failed, 0, 'nothing failed');
    assert.equal(job.done, want.length, 'one tile per address, over four levels');
    assert.deepEqual(sorted(app.cached()), sorted(want), 'every stored key is an address worked out by hand');
    assert.equal(app.MB.offline.areas.length, 1);

    await app.MB.offline.remove(app.MB.offline.areas[0].id);
    assert.deepEqual(app.cached(), [], 'and its tiles are gone');
    assert.deepEqual(app.MB.offline.areas, []);
  });
}

test('deleting one of two overlapping areas keeps exactly what the other one covers', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  const p = providerOf('custom:big512');
  const one = { name: 'West', bounds: [[40.6, -74.1], [40.75, -73.95]], zMin: 10, zMax: 12 };
  const two = { name: 'East', bounds: [[40.65, -74.0], [40.8, -73.85]], zMin: 10, zMax: 12 };
  await app.MB.offline.download(one);
  await app.MB.offline.download(two);
  const theirs = addressesOf(p, two.bounds, two.zMin, two.zMax, false);
  const mine = addressesOf(p, one.bounds, one.zMin, one.zMax, false);
  assert.ok(mine.some(u => theirs.includes(u)), 'the two areas do share tiles');
  assert.ok(mine.some(u => !theirs.includes(u)), 'and each has tiles of its own');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(mine.concat(theirs))), 'both areas were stored');

  const west = app.MB.offline.areas.find(a => a.name === 'West');
  await app.MB.offline.remove(west.id);
  // nothing the other area covers was deleted, and nothing of this one was left behind
  assert.deepEqual(sorted(app.cached()), sorted(theirs));
});

test('a size estimate counts a 512 px tile as about four 256 px ones', () => {
  const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
  const plain = A.spec('custom:letters'), big = A.spec('custom:big512');
  assert.equal(O.estimateMB(1024, 'custom:letters', plain), 22, '22 KB a tile');
  assert.equal(O.estimateMB(1024, 'custom:big512', big), 88, 'four times that for a 512 px tile');
  assert.equal(O.estimateMB(1024, 'esriSat', A.spec('esriSat')), 40, 'the imagery provider has its own figure');
  // the dialog's figures together: a quarter of the tiles at about four times the size is about the same download
  const box = [[40.6, -74.1], [40.8, -73.9]];
  const mb = k => O.estimateMB(A.count(A.spec(k), box, 12, 12), k, A.spec(k));
  assert.ok(Math.abs(mb('custom:big512') - mb('custom:letters')) < mb('custom:letters'), 'both say about the same megabytes');
});

/* ---------------------------------------------------------------- the preload */

test('the preload fetches the next level\'s addresses inside the middle of the view, and nothing else', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  await app.MB.tilePrefetch.run();
  // the middle half of the view, one level in: for a 512 px provider at zoom 12 that is level 12
  const padded = app.L.latLngBounds(app.view.bounds).pad(-0.25);
  const box = app.MB.tileAddress.box(padded);
  const want = addressesOf(providerOf('custom:big512'), box, 13, 13, false);
  assert.ok(want.length > 3 && want.length <= 24, 'a handful of tiles, under the preload\'s own limit');
  assert.ok(want.every(u => /\/hd\/12\//.test(u)), 'all of them on level 12');
  assert.deepEqual(sorted(app.fetched), sorted(want), 'exactly those were fetched');

  // a second round of the same view asks for nothing again, and a volunteer-run server is never preloaded
  app.fetched.length = 0;
  await app.MB.tilePrefetch.run();
  assert.deepEqual(app.fetched, []);
  app.use('osm');
  app.MB.tilePrefetch.lastKey = '';
  await app.MB.tilePrefetch.run();
  assert.deepEqual(app.fetched, [], 'nothing is preloaded from a community tile server');
});
