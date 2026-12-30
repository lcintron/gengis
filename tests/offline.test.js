'use strict';
// Offline areas and the tile preload (js/offline.js, js/tiles.js) against the addresses the map really asks for.
// Everything they do goes through MB.tileAddress, which works an address out of a base map as plain data
// (MB.baseMapSpec, js/store.js) - so this test holds that module to tests/fixtures/tiles/urls.json, the addresses
// recorded from the running app and worked out a second time from plain arithmetic in tests/parity.test.js, and then
// holds a download, a delete and a preload to the same arithmetic written out again here by hand.
//
// The real modules run in a sandbox with a map library that records instead of drawing (as tests/parity.test.js), a
// Cache Storage of plain Maps, and the fixture providers as the device's own. WMS is in it too: the box of ground a
// WMS address carries is js/tiles.js's own arithmetic now, and every digit of it is held here, as text, to the
// addresses recorded from the engine that drew the map (tests/fixtures/tiles/wms-engine.json) - with no browser and
// no library, which is what tests/exactmath.js is for.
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
// Where this app is served from, for an address that has no scheme or no host of its own.
const PAGE = 'https://app.example.com/gengis/index.html';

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
// An address as Cache Storage names it, written out here the way the browser itself would: a request of its own,
// with the fragment cut off first (the cache leaves it out of the name and out of a match).
const named = u => new Request(String(u).replace(/#[\s\S]*$/, '')).url;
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

// Cache Storage as plain Maps, named and behaving as the browser's own:
//  - an entry is named by the parsed address, so two spellings of one address are one entry (the host in lower case,
//    the default port dropped, a space as %20) - what made a delete take another area's tiles;
//  - keys() refuses above a limit, as Chromium's does somewhere between 15,000 and 20,000 entries ("Operation too
//    large"), which is the size the devices with the most to clean up are at;
//  - delete() says whether there was anything there, which is how a delete knows what it really did;
//  - and every call can be made to yield in the middle, so a test can interleave a delete and a download.
function fakeCaches() {
  // As the browser names an entry: the parsed address, with no fragment - the cache leaves it out of the name and
  // out of a match. (A request, as Cache Storage itself makes one, and not the URL parser the app reaches for: the
  // two must agree without being the same expression. A request cannot be made from an address with a password in
  // it at all, which is why the cache throws for one.) A request in a browser resolves what it is given against the
  // page; there is no page in a sandbox, so it is given the one this app is pretending to be served from.
  const name0 = u => new Request(new URL(String(u).replace(/#[\s\S]*$/, ''), PAGE).href).url;
  const stores = new Map();
  const counts = { keys: 0 };
  const limit = { keys: Infinity };
  let between = null; // called before each cache call, so a test can slip work in between two of them
  return {
    stores, counts, limit,
    setBetween: fn => { between = fn; },
    keysOf: name => Array.from((stores.get(name) || new Map()).keys()),
    seed: (name, urls) => { const m = stores.get(name) || new Map(); urls.forEach(u => m.set(name0(u), { url: name0(u) })); stores.set(name, m); },
    api: {
      has: async name => stores.has(name),
      open: async name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const m = stores.get(name);
        // (the address as it was asked for, before this names it: a test can see what the app handed over)
        const step = async (what, url) => { if (between) await between(what, String(url)); };
        return {
          match: async url => { await step('match', url); return m.get(name0(url)); },
          put: async (url, res) => { await step('put', url); m.set(name0(url), res); },
          delete: async url => { await step('delete', url); return m.delete(name0(url)); },
          keys: async () => {
            counts.keys++;
            if (m.size > limit.keys) { const e = new Error('Operation too large'); e.name = 'AbortError'; throw e; }
            return Array.from(m.keys()).map(u => ({ url: u }));
          }
        };
      },
      delete: async name => stores.delete(name)
    }
  };
}

// The browser's own locks, one set per origin: every window of the app waits for the same turn. ifAvailable asks
// without waiting, as the app does to see whether a download is filling the cache somewhere.
function fakeLocks() {
  const busy = new Map(); // name -> a promise that settles when it is free again
  const stop = () => { const e = new Error('The request was aborted.'); e.name = 'AbortError'; return e; };
  return {
    request: async (name, optsOrFn, maybeFn) => {
      const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
      const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn || {});
      if (opts.ifAvailable && busy.has(name)) return fn(null);
      // A signal takes the request out of the queue and the promise rejects with an AbortError, as the browser's own
      // does: nothing of fn ever runs (what the app leans on when a download waiting its turn is canceled).
      let aborted = null;
      if (opts.signal) {
        if (opts.signal.aborted) throw stop();
        aborted = new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(stop()), { once: true }));
        aborted.catch(() => {}); // (nothing is left unhandled when the wait ends another way)
      }
      while (busy.has(name)) await (aborted ? Promise.race([busy.get(name), aborted]) : busy.get(name));
      if (opts.signal && opts.signal.aborted) throw stop();
      let free;
      busy.set(name, new Promise(r => { free = r; }));
      try { return await fn({ name }); } finally { busy.delete(name); free(); }
    }
  };
}

// One device: its storage, its cache and its locks. Hand it to offlineApp twice for two windows of the app.
// opts.locks: 'none' for a browser that has no Web Locks at all, 'refused' for one that will not give these out.
const newDevice = opts => ({
  cache: fakeCaches(), ls: new Map(),
  locks: (opts && opts.locks === 'none') ? null
    : (opts && opts.locks === 'refused') ? { request: async () => { const e = new Error('The request was denied.'); e.name = 'NotAllowedError'; throw e; } }
      : fakeLocks()
});

// opts.math: the Math the modules run with, for the one test that needs arithmetic rounded better than this
// machine's own (tests/exactmath.js).
function offlineApp(device, opts) {
  const dev = device || newDevice();
  const math = (opts && opts.math) || Math;
  const kit = fakeLibrary();
  const cache = dev.cache;
  const ls = dev.ls;
  const fetched = [];
  const timers = [];
  const view = { zoom: 12, bounds: [[40.6, -74.1], [40.8, -73.9]] };
  const node = () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, setAttribute() {}, appendChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], innerHTML: '', textContent: '' });
  const map = {
    getZoom: () => view.zoom, getBounds: () => kit.latLngBounds(view.bounds),
    // What should I load, and the same view flat and north-up (js/mapkit/map.js): every view here is flat already,
    // so both are the view itself.
    viewBounds: () => kit.latLngBounds(view.bounds),
    flatBounds: () => kit.latLngBounds(view.bounds),
    on() {}, off() {}, hasLayer: () => false, addLayer() {}, removeLayer() {}
  };
  // Tile requests can be held part-way, so a test can look at the app while a download is in flight.
  const held = { on: null };
  const signals = []; // the signal each tile was asked for with, so a cancel's reach can be seen
  const fetch = async (url, opts) => {
    fetched.push(String(url));
    signals.push(opts && opts.signal);
    if (held.on) await held.on;
    return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => new ArrayBuffer(16), body: null };
  };
  const pictures = []; // every <img> the app made
  class Image { constructor() { pictures.push(this); } }
  const logs = [];  // what the app would write to the console
  const dom = { splash: null }; // the start-up splash, while the app still has one up
  const ctx = {
    window: { MB: { kit } }, Math: math, Date, JSON, Promise, URL, URLSearchParams, Request, Response, AbortController, AbortSignal, Image,
    console: { warn: (...a) => logs.push(a.map(v => String(v && v.message ? v.message : v)).join(' ')), log() {}, error() {} },
    document: { createElement: node, getElementById: id => (id === 'splash' ? dom.splash : null), body: { appendChild() {} }, addEventListener() {} },
    navigator: { onLine: true, storage: {}, locks: dev.locks || undefined },
    localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) },
    caches: cache.api, fetch,
    location: { protocol: 'https:', href: PAGE }, // the page the app is served from: what an address with no scheme of its own is resolved against
    // every turn the app hands back to the page, so a test can see that long work is done in slices
    setTimeout: (fn, ms) => { timers.push(ms || 0); return setTimeout(fn, ms); },
    clearTimeout, setInterval: () => 0, clearInterval: () => {}
  };
  ctx.window.caches = cache.api;
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/mapsources.js', 'js/tiles.js', 'js/offline.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  const MB = ctx.window.MB;
  const toasts = []; // what the app would say out loud (the notice about areas that need downloading again)
  MB.toast = m => toasts.push(m);
  const providers = JSON.parse(JSON.stringify(PROVIDERS)); // this app's own copy: a test may add to it
  MB.settings = { providers, keys: {}, prefetchTiles: 'on' };
  MB.getProvider = id => providers.find(p => p.id === id);
  MB.map = map;
  MB.offline.init();
  // the base map on screen, as MB.setBasemap leaves it (no drawing is needed for an address)
  const use = key => { MB.state.basemap = key; };
  use('esriSat');
  const hold = () => { let release; held.on = new Promise(r => { release = r; }); return () => { held.on = null; release(); }; };
  return { MB, kit, cache, view, fetched, pictures, page: ctx, signals, timers, logs, dom, use, providers, toasts, hold, device: dev, storage: ls, cached: () => cache.keysOf(CACHE) };
}

/* ---------------------------------------------------------------- the addresses */

test('every base map\'s addresses are the ones it is pinned asking for, at both pixel densities', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  let checked = 0;
  for (const dpr of ['dpr1', 'dpr2']) {
    A.retina = () => dpr === 'dpr2';
    for (const key of Object.keys(URLS[dpr])) {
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
  // every base map, at every pinned place, at both densities, and the blended source's second layer
  assert.equal(checked, 140, 'addresses checked against the pinned ones');
});

/* ---------------------------------------------------------------- the WMS addresses, as text
 * A WMS server is asked for a picture of a box of ground, which the address carries as four floating-point numbers,
 * and an offline area is kept under the whole address, so a box whose last digit differs is a tile a downloaded area
 * no longer answers for. Two things can move that last digit, and only one of them is a bug:
 *   - writing one of the library's own steps the other way round (dividing by pi/180 where it multiplies by 180/pi)
 *     changes about a quarter of all tiles, by about three parts in 10^15;
 *   - and the engine itself: Math.exp, Math.atan, Math.log and Math.sin are not pinned by the language, and V8's
 *     became correctly rounded - always the nearest double there is - somewhere between Chromium 130 and 159. An
 *     older engine answers up to four parts in 10^15 away on some inputs, which has already moved about 13% of
 *     web-mercator boxes once. Nothing compared to a tolerance can tell the two apart.
 *
 * tests/fixtures/tiles/wms-engine.json is the addresses themselves, recorded tile by tile from the engine that drew
 * the map (tests/e2e/wms-addresses.spec.js) on a browser whose answers are the correctly rounded ones. Given four
 * correctly rounded functions (tests/exactmath.js), any machine works those same strings out - so they are compared
 * here, as text, with no browser and no map library, which is the witness that outlives both. The browser reads the
 * same file back a second time, which says the app agrees with the engine actually running it. */

const ENGINE = tilesJson('wms-engine.json');
const exactMath = require('./exactmath.js');

// What a correctly rounded engine answers, for inputs this arithmetic really uses. Recorded from Chrome 159, whose
// Math is correctly rounded, and written out as decimals, which round-trip exactly. Thirteen of these twenty-six are
// inputs where node's own Math answers differently - so this is also the list that says the four functions below are
// needed at all.
const CORRECTLY_ROUNDED = {
  exp: [[2.3561944901923453, 10.550724074197765], [-0.1963495408493621, 0.8217249580338771],
    [-3.092505268377453, 0.04538810247151128], [3.1170489609836234, 22.579647805825108],
    [1, 2.718281828459045], [0, 1], [-1, 0.36787944117144233], [0.5, 1.6487212707001282]],
  atan: [[0.05258927313972453, 0.05254087257651529], [3.5709103338006978, 1.2977499426086128],
    [1, 0.7853981633974483], [0.5, 0.4636476090008061], [2, 1.1071487177940904]],
  log: [[23.140692632779313, 3.1415926535897953], [22.579647805825093, 3.1170489609836225],
    [0.21174161234835634, -1.552388557340269], [0.21858978008733157, -1.5205584559916423],
    [2, 0.6931471805599453], [10, 2.302585092994046], [1.5, 0.4054651081081644]],
  sin: [[-1.4800823803256156, -0.9958883107162974], [-1.3566697291491328, -0.977162359695075],
    [0.2802653400290147, 0.2766106453105522], [1, 0.8414709848078965], [0.5, 0.479425538604203],
    [Math.PI / 2, 1]]
};

test('the four functions worked out to the last digit answer as a correctly rounded engine does', t => {
  let differsHere = 0, checked = 0;
  for (const name of Object.keys(CORRECTLY_ROUNDED)) {
    for (const [input, want] of CORRECTLY_ROUNDED[name]) {
      assert.equal(exactMath[name](input), want, `${name}(${input})`);
      if (Math[name](input) !== want) differsHere++;
      checked++;
    }
  }
  assert.equal(checked, 26);
  // How many of them this machine's own Math gets otherwise: said, never asserted on. It is 13 on a node whose V8
  // predates Chromium 159 and 0 on one that has caught up, and both are fine - the four functions are what makes the
  // test below work on a machine that has not caught up, and they cost nothing on one that has.
  t.diagnostic(`this engine answers ${differsHere} of the ${checked} differently`);

  // the identities, as a reader's sanity check on the series above
  assert.equal(exactMath.exp(0), 1);
  assert.equal(exactMath.log(1), 0);
  assert.equal(exactMath.atan(0), 0);
  assert.equal(exactMath.sin(0), 0);
  assert.equal(Object.is(exactMath.sin(-0), -0), true, 'and sin of minus nothing is minus nothing');
  assert.equal(Object.is(exactMath.atan(-0), -0), true, 'as is arctan of it');
  assert.equal(exactMath.atan(1) * 4, Math.PI);
  assert.equal(exactMath.log(2), Math.LN2);
  assert.equal(exactMath.exp(1), Math.E);
});

test('each of the four refuses anything outside the range it is proven for, rather than answering', () => {
  // They stand in for Math inside whole modules (the test below), so a value they cannot do has to stop the test
  // loudly: the alternatives are a wrong digit in a tile's address, or a loop that never ends. Nothing here calls
  // one with a value that could hang - every case is refused before any series starts.
  const refuses = (name, v) => assert.throws(() => exactMath[name](v), RangeError,
    `${name}(${Object.is(v, -0) ? '-0' : v}) is refused`);
  const NOT_A_NUMBER = [NaN, Infinity, -Infinity];
  for (const name of ['exp', 'log', 'atan', 'sin']) for (const v of NOT_A_NUMBER) refuses(name, v);
  // too big for the series each one is carried for
  refuses('exp', 100.0000001); refuses('exp', -100.0000001); refuses('exp', 1e300);
  refuses('log', 1.0000001e18); refuses('log', 1e300);
  refuses('atan', 1000000.1); refuses('atan', 1e300);
  refuses('sin', 10.0000001); refuses('sin', -10.0000001); refuses('sin', 1e6);
  // and log, which is a logarithm: nothing at all, either sign of it, and anything below it
  refuses('log', 0); refuses('log', -0); refuses('log', -1); refuses('log', 9.9e-10); refuses('log', -1e300);
  // too small for 320 bits of fraction to hold - where the answer would quietly come out as nothing
  refuses('atan', 1e-71); refuses('atan', -1e-71); refuses('atan', Number.MIN_VALUE);
  refuses('sin', 1e-71); refuses('sin', -1e-71); refuses('sin', -Number.MIN_VALUE);

  // the edges themselves are answered, and so is every value the box arithmetic really uses
  for (const [name, v] of [['exp', 100], ['exp', -100], ['exp', 0], ['exp', -0], ['exp', Number.MIN_VALUE],
    ['log', 1e-9], ['log', 1e18], ['log', 1], ['log', 4194304], ['atan', 1e6], ['atan', -1e6], ['atan', 1e-70], ['atan', 0], ['atan', -0],
    ['sin', 10], ['sin', -10], ['sin', 1e-70], ['sin', 0], ['sin', -0]]) {
    assert.equal(Number.isFinite(exactMath[name](v)), true, `${name}(${Object.is(v, -0) ? '-0' : v}) is answered`);
  }
  // the message says which function and which value, so a later test under this Math is easy to place
  assert.throws(() => exactMath.log(0), /exactmath\.log\(0\): outside 1e-9 to 1e18/);
  assert.throws(() => exactMath.log(-0), /exactmath\.log\(-0\)/, 'minus nothing is not hidden as nothing');
  assert.throws(() => exactMath.sin(1e6), /exactmath\.sin\(1000000\): outside -10 to 10/);
});

test('every pinned WMS address is the one js/tiles.js works out, character for character', () => {
  // The app's own modules, with those four functions in place of this machine's: no browser, no map library, and
  // every address of the file compared as the text it is.
  const app = offlineApp(null, { math: exactMath.mathWithExactFunctions() }), A = app.MB.tileAddress;
  A.retina = () => !!ENGINE.retina; // the density the file was recorded at ({r} in a WMS address follows the device)
  assert.ok(Array.isArray(ENGINE._note) && ENGINE._note.length, 'the file says what it is');
  assert.ok(ENGINE.tiles.length > 150, 'a few hundred tiles');
  assert.ok(ENGINE.cases.length > 10, 'and a base map per way a WMS address comes out');
  let checked = 0;
  for (const c of ENGINE.cases) {
    assert.equal(c.urls.length, ENGINE.tiles.length, c.name + ': an address per tile');
    assert.equal(c.spec.kind, 'wms', c.name + ': a WMS base map');
    ENGINE.tiles.forEach(([x, y, z], i) => {
      // The base map is in the file as plain data, so this needs no provider list either. (A fresh copy each time:
      // nothing here may write into the file's own data.)
      const spec = JSON.parse(JSON.stringify(c.spec));
      assert.equal(A.urlsAt(spec, x, y, z)[0], c.urls[i], `${c.name}: tile ${x}/${y} at level ${z}`);
      checked++;
    });
  }
  // every case, at every tile - the count is here so that a file quietly emptied of cases cannot pass
  assert.equal(checked, ENGINE.cases.length * ENGINE.tiles.length);
  assert.ok(checked > 2000, 'addresses checked as text: ' + checked);

  // and the file really holds the two tiles that tell the two ways of writing the conversion apart
  for (const t of [[0, 14, 4], [0, 15, 4]]) {
    assert.ok(ENGINE.tiles.some(([x, y, z]) => x === t[0] && y === t[1] && z === t[2]), 'tile ' + t.join('/') + ' is pinned');
  }
  const m = ENGINE.cases.find(c => c.name === 'm111');
  assert.match(m.urls[ENGINE.tiles.findIndex(([x, y, z]) => x === 0 && y === 14 && z === 4)], /-17532819\.79994061/,
    'and the digits the engine asked that one for');
});

test('on this machine\'s own Math those addresses differ, at most, in the last digits of the box', t => {
  // Said out loud rather than left to be discovered: without the four functions above the app is still right about
  // every address, and about the ground every box covers, but a JavaScript engine that rounds its exp and log the
  // old way shows in the digits. That is the engine's doing and not the app's, and it is why the test above hands
  // over its own arithmetic. On an engine that has caught up nothing differs at all, which is just as good: how many
  // differ is reported, never asserted on.
  const app = offlineApp(), A = app.MB.tileAddress;
  A.retina = () => !!ENGINE.retina;
  const bbox = /bbox=([^&]*)$/;
  let same = 0, lastDigits = 0;
  for (const c of ENGINE.cases) {
    ENGINE.tiles.forEach(([x, y, z], i) => {
      const mine = A.urlsAt(JSON.parse(JSON.stringify(c.spec)), x, y, z)[0], pinned = c.urls[i];
      if (mine === pinned) { same++; return; }
      assert.equal(mine.replace(bbox, ''), pinned.replace(bbox, ''), `${c.name}: ${x}/${y} at ${z}: only the box differs`);
      const got = bbox.exec(mine)[1].split(','), want = bbox.exec(pinned)[1].split(',');
      assert.equal(got.length, want.length, 'the box still has four corners');
      got.forEach((v, k) => assert.ok(Math.abs(Number(v) - Number(want[k])) <= Math.abs(Number(want[k])) * 1e-13,
        `${c.name}: ${x}/${y} at ${z}: corner ${k}: ${v} is not ${want[k]}`));
      lastDigits++;
    });
  }
  const total = ENGINE.cases.length * ENGINE.tiles.length;
  assert.equal(same + lastDigits, total, 'every pinned address was looked at');
  t.diagnostic(`${same} of ${total} addresses come out identical on this engine's own Math; ${lastDigits} differ in the last digits of the box`);
});

test('a WMS tile\'s box of ground is the ground that tile covers', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  // The text of every address is pinned above. What is read here is what those numbers mean: that the box is the
  // ground of the tile (its own corners, worked out a second time from the slippy-map formula), in the projection
  // the server is asked in, with the axis order WMS 1.3.0 gives EPSG:4326 - latitude first. A box pinned with its
  // corners swapped would be pinned wrong, and only this says otherwise. (To a tolerance on purpose: this is the
  // meaning of the numbers, not their digits.)
  const box = (key, x, y, z) => {
    const u = new URL(A.urlsAt(A.spec(key), x, y, z)[0]);
    return { bbox: u.searchParams.get('bbox').split(',').map(Number), crs: u.searchParams.get('crs') || u.searchParams.get('srs') };
  };
  const corners = (x, y, z) => ({ west: lngAt(x, z), east: lngAt(x + 1, z), north: latAt(y, z), south: latAt(y + 1, z) });
  const mercator = (lat, lng) => ({ x: 6378137 * lng * RAD, y: 6378137 * Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) });
  for (const [x, y, z] of [[4, 3, 3], [1205, 1540, 12], [120589, 78655, 17], [0, 0, 1]]) {
    const c = corners(x, y, z), where = `${x}/${y} at ${z}`;
    // EPSG:4326: the corners in degrees. 1.1.1 sends them x first, 1.3.0 latitude first.
    const geo111 = box('custom:wms111geo', x, y, z);
    assert.equal(geo111.crs, 'EPSG:4326', where + ': the projection it is asked in');
    [c.west, c.south, c.east, c.north].forEach((v, i) => assert.ok(Math.abs(geo111.bbox[i] - v) < 1e-9, `${where}: 1.1.1 in degrees, corner ${i}: ${geo111.bbox[i]} is not ${v}`));
    const geo130 = box('custom:wms130geo', x, y, z);
    [c.south, c.west, c.north, c.east].forEach((v, i) => assert.ok(Math.abs(geo130.bbox[i] - v) < 1e-9, `${where}: 1.3.0 in degrees, latitude first, corner ${i}: ${geo130.bbox[i]} is not ${v}`));
    // EPSG:3857: the same corners in meters, and the axis order is x first whatever the version
    const sw = mercator(c.south, c.west), ne = mercator(c.north, c.east);
    for (const key of ['custom:wms111', 'custom:wms130']) {
      const m = box(key, x, y, z);
      assert.equal(m.crs, 'EPSG:3857', where + ': ' + key + ' is asked in meters');
      [sw.x, sw.y, ne.x, ne.y].forEach((v, i) => assert.ok(Math.abs(m.bbox[i] - v) < 1e-5, `${where}: ${key}, corner ${i}: ${m.bbox[i]} is not ${v}`));
    }
  }
  // and the level a WMS tile is addressed at is the map's own zoom: a box at one level is not the box at another
  const deep = box('custom:wms111', 2410, 3080, 13);
  assert.ok(Math.abs(deep.bbox[0] - mercator(0, lngAt(2410, 13)).x) < 1e-5, 'a deeper level is a smaller box, in its own place');

  // The first and last row of a level run to where the web mercator grid itself stops, which is a whisker short of
  // where the row's own edge would be (the library holds a latitude to 85.0511287798, and the top row's edge is
  // 85.05112877980659): 8.5 micrometers of ground, and a different address all the same.
  const top = box('custom:wms111', 0, 0, 1), bottom = box('custom:wms111', 0, 1, 1);
  const edge = 6378137 * Math.log(Math.tan(Math.PI / 4 + 85.0511287798 * RAD / 2));
  assert.ok(Math.abs(top.bbox[3] - edge) < 1e-9, `the top of the grid: ${top.bbox[3]} is not ${edge}`);
  assert.ok(Math.abs(bottom.bbox[1] + edge) < 1e-9, `and the bottom of it: ${bottom.bbox[1]} is not ${-edge}`);
});

test('a WMS base map of another tile size, or with the row in its address, is asked as the map library asks it', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  // Shapes the settings form and a hand-made map source file can give a WMS base map but the fixture providers do
  // not have: a tile size of its own, and an address that spells the row out. The map library takes both (the
  // picture it asks for is the tile's size, and a WMS address is a template like any other), so they are read here.
  const wms = (url, options) => ({ kind: 'wms', crs: '', url, options: Object.assign({ layers: 'test:roads', format: 'image/png', transparent: false, version: '1.1.1' }, options) });
  const at = (spec, x, y, g) => new URL(A.urlsAt(spec, x, y, g)[0]);

  // 512 px tiles: the picture asked for is 512 px square, and the box is the ground of that bigger tile - which is
  // the ground of the 256 px tile of the level below, because the level in an address is already the coarser one.
  const big = at(wms('https://w.example.com/wms', { tileSize: 512, zoomOffset: -1 }), 1205, 1540, 12);
  assert.equal(big.searchParams.get('width'), '512', 'the picture is as big as the tile');
  assert.equal(big.searchParams.get('height'), '512');
  assert.equal(big.searchParams.get('bbox'), at(wms('https://w.example.com/wms'), 1205, 1540, 12).searchParams.get('bbox'),
    'and it covers the ground that column and row of that level covers');
  const plain256 = at(wms('https://w.example.com/wms'), 1205, 1540, 12);
  assert.equal(plain256.searchParams.get('width'), '256', 'a 256 px tile asks for a 256 px picture');

  // The row in the address: counted from the north as it stands, from the south as {-y}, and {y} itself flipped
  // where the source says its rows are inverted - the same three the map library fills a template with.
  const rows = u => u.pathname;
  assert.equal(rows(at(wms('https://w.example.com/{z}/{x}/{y}/{-y}/wms'), 1205, 1540, 12)), '/12/1205/1540/2555/wms');
  assert.equal(rows(at(wms('https://w.example.com/{z}/{x}/{y}/{-y}/wms', { tms: true }), 1205, 1540, 12)), '/12/1205/2555/2555/wms');
  assert.equal(rows(at(wms('https://w.example.com/{z}/{x}/{-y}/wms'), 0, 0, 3)), '/3/0/7/wms', 'the last row of the level, not of the view');

  // A source that asks the library to double its tiles on a high-density screen asks for a picture twice the size.
  // (No base map the app builds says so - the option is the library's own - but a spec read back from an area can.)
  const twice = (retina, options) => { A.retina = () => retina; const u = at(wms('https://w.example.com/wms', options), 1, 2, 3); A.retina = () => false; return u.searchParams.get('width') + 'x' + u.searchParams.get('height'); };
  assert.equal(twice(false, { detectRetina: true }), '256x256', 'an ordinary screen asks for the tile\'s own size');
  assert.equal(twice(true, { detectRetina: true }), '512x512', 'a high-density one asks for twice it');
  assert.equal(twice(true, { detectRetina: true, tileSize: 512 }), '1024x1024', 'twice a 512 px tile');
  assert.equal(twice(true, {}), '256x256', 'and a source that does not ask for it never gets it');

  // What WMS itself is asked for when a base map names none of it: the library's own defaults for the request.
  const bare = at({ kind: 'wms', crs: '', url: 'https://w.example.com/wms', options: {} }, 1, 2, 3);
  assert.equal(bare.searchParams.get('format'), 'image/jpeg', 'the format the library asks for by default');
  assert.equal(bare.searchParams.get('layers'), '', 'no layer named');
  assert.equal(bare.searchParams.get('styles'), '');
  assert.equal(bare.searchParams.get('service'), 'WMS');
  assert.equal(bare.searchParams.get('request'), 'GetMap');
  assert.equal(bare.searchParams.get('version'), '1.1.1');
  assert.equal(bare.searchParams.get('srs'), 'EPSG:3857', 'and web mercator, under the name a 1.1.1 request gives it');
});

test('a template that names a value the map library keeps as an object of its own is filled as the library fills it', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  // A coverage area and a projection are objects the library makes, with no text of their own: a template that names
  // one is filled with "[object Object]". Nonsense in an address, and nonsense is what the map really asks for - so
  // it is what a download has to store, or the area it stores is one the map never looks in.
  // (the address as it stands, not read back through a URL, which would spell a space in it as %20)
  const path = s => A.urlsAt(s, 1, 2, 3)[0].replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '');
  const xyz = (url, extra) => Object.assign({ kind: 'xyz', url, options: {} }, extra);
  assert.equal(path(xyz('https://t.example.com/{bounds}/x.png')), '/null/x.png', 'a base map that covers everywhere');
  assert.equal(path(xyz('https://t.example.com/{bounds}/x.png', { bounds: [[40.4, -74.3], [41, -73.6]] })), '/[object Object]/x.png',
    'and one with a coverage area, which the library holds as a box of its own');
  // A WMS layer carries two options the rest do not: the projection it is asked in, and whether the request is sent
  // in capitals. The projection is a name here and an object there, so it reads as one or the other.
  const wms = (url, crs) => ({ kind: 'wms', crs, url, options: { layers: 'a', format: 'image/png', transparent: false, version: '1.1.1' } });
  assert.equal(path(wms('https://w.example.com/{crs}/wms', '')), '/null/wms', 'web mercator: the map\'s own, which the layer holds as nothing');
  assert.equal(path(wms('https://w.example.com/{crs}/wms', 'EPSG:4326')), '/[object Object]/wms', 'and a projection of its own');
  assert.equal(path(wms('https://w.example.com/{uppercase}/wms', '')), '/false/wms');
  assert.equal(path(Object.assign(wms('https://w.example.com/{bounds}/wms', ''), { bounds: [[40.4, -74.3], [41, -73.6]] })), '/[object Object]/wms');
  // but a plain tile layer has neither, so naming one is the same error as naming anything else it does not have
  for (const n of ['crs', 'uppercase']) {
    assert.throws(() => A.urlsAt(xyz('https://t.example.com/{' + n + '}/x.png'), 1, 2, 3), /No value provided/, '{' + n + '} is no option of a plain tile layer');
  }
});

test('a WMS tile is @2x on a high-density screen whatever density an area was stored at', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  // {r} in a WMS address is filled from the screen, not from the density an area recorded, because that is what the
  // map library does with it (it reads the device and nothing else). An area never records one for a WMS source -
  // there is no addressing kept for those - so a spec that carries one must not move the address all the same.
  const spec = retina => ({ kind: 'wms', crs: '', retina, url: 'https://w.example.com/wms{r}', options: { layers: 'a', format: 'image/png', transparent: false, version: '1.1.1' } });
  const path = s => new URL(A.urlsAt(s, 1, 2, 3)[0]).pathname;
  A.retina = () => false;
  for (const stored of [undefined, false, true]) assert.equal(path(spec(stored)), '/wms', 'an ordinary screen, stored density ' + stored);
  A.retina = () => true;
  for (const stored of [undefined, false, true]) assert.equal(path(spec(stored)), '/wms@2x', 'a high-density screen, stored density ' + stored);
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

  // a box wider than the world is held to the columns and rows that level has
  assert.deepEqual(plain(A.range(A.spec('custom:letters'), [[-89, -200], [89, 200]], 2)), { z: 2, x0: 0, x1: 3, y0: 0, y1: 3 },
    'no column before the first, no row past the last');
});

test('a blended source\'s sublayers are addressed one per layer that covers the level', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  const spec = A.spec('custom:blend');
  // Written out, address for address: the base layer at every level, the overlay only at the levels it covers (10 to
  // 16) and with its rows counted from the south (tms), and a server picked from its own two names by column + row.
  const BASE = 'https://tiles.example.com/base', OVER = s => `https://${s}.tiles.example.com/overlay`;
  const cases = [
    [301, 384, 10, [`${BASE}/10/301/384.png`, `${OVER('o2')}/10/301/639.png`]],
    [302, 385, 10, [`${BASE}/10/302/385.png`, `${OVER('o2')}/10/302/638.png`]],
    [1, 2, 3, [`${BASE}/3/1/2.png`]],                       // under the overlay's own first level
    [0, 0, 16, [`${BASE}/16/0/0.png`, `${OVER('o1')}/16/0/65535.png`]],
    [5, 6, 17, [`${BASE}/17/5/6.png`]]                      // past the overlay's own last level
  ];
  for (const [x, y, z, want] of cases) {
    assert.deepEqual(plain(A.urlsAt(spec, x, y, z)), want, `the sublayer addresses of ${x}/${y} at ${z}`);
    // the same addresses, each with the alpha its sublayer is drawn at: what the map composes a tile from
    // (js/mapkit/basemap.js). The fixture gives the base layer 1 and the overlay 0.45.
    assert.deepEqual(plain(A.blendAt(spec, x, y, z)),
      want.map((url, i) => ({ url, alpha: [1, 0.45][i] })), `the pictures of ${x}/${y} at ${z}`);
  }
  // Nothing else is blended: a source of one picture answers with none of these, so the map knows to ask for it
  // the plain way.
  assert.deepEqual(plain(A.blendAt(A.spec('custom:letters'), 1, 2, 3)), []);
  // An alpha a definition never gave, or gave as nonsense, is 1 - the sublayer is drawn as it is.
  const odd = JSON.parse(JSON.stringify(spec));
  odd.alphas = [null, 'x'];
  assert.deepEqual(plain(A.blendAt(odd, 301, 384, 10)).map(p => p.alpha), [1, 1]);
  // A hand-made definition can write its servers with spaces around them. That is read as a list whose first and
  // last name are empty, so two tiles in three are asked for without a subdomain - which is what the map library's
  // own blended layer did as well, so an area already downloaded is still found under these addresses. Pinned as it
  // is rather than as it ought to be: changing it would lose those areas.
  spec.sublayers[1].subdomains = ' abc ';
  assert.deepEqual(plain(A.urlsAt(spec, 301, 384, 10)),
    [`${BASE}/10/301/384.png`, `${OVER('abc')}/10/301/639.png`], 'the middle name of the three');
  assert.deepEqual(plain(A.urlsAt(spec, 302, 385, 10)),
    [`${BASE}/10/302/385.png`, `${OVER('')}/10/302/638.png`], 'and an empty one, as it always was');
  // and a definition with no address of its own is still asked for its sublayers' (the map draws it)
  spec.url = '';
  assert.equal(A.can(spec), true, 'a blended source is addressed by its sublayers alone');
  assert.ok(Array.from(A.urls(spec, [[40.6, -74.1], [40.75, -73.95]], 12, 12)).length > 3, 'and it has addresses');
});

test('a template that names an option the map library has by default is filled in as the library fills it', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  // The library hands its template filling the whole merged set of options, its own defaults included, so a
  // provider may name one of them. ({tileSize} is how more than one real provider asks for its 512 px tiles.)
  const spec = A.spec('custom:letters');
  spec.url = 'https://t.example.com/{tileSize}/{zoomOffset}/{minZoom}/{z}/{x}/{y}.png';
  assert.deepEqual(plain(A.urlsAt(spec, 301, 384, 10)), ['https://t.example.com/256/0/0/10/301/384.png'], 'the library\'s own defaults');
  const big = A.spec('custom:big512');
  big.url = 'https://t.example.com/{tileSize}/{zoomOffset}/{z}/{x}/{y}.png';
  assert.deepEqual(plain(A.urlsAt(big, 150, 192, 9)), ['https://t.example.com/512/-1/9/150/192.png'], 'and the base map\'s own over them');
  // the two the library has that a base map's own options never carry, and the one it hands over split into letters
  const more = A.spec('custom:letters');
  more.url = 'https://t.example.com/{bubblingMouseEvents}/{subdomains}/{z}/{x}/{y}.png';
  assert.deepEqual(plain(A.urlsAt(more, 301, 384, 10)), ['https://t.example.com/true/a,b,c/10/301/384.png'],
    'a word of subdomains is a list of letters there, as the library\'s own initialize leaves it');
  const list = A.spec('custom:list');
  list.url = 'https://t.example.com/{subdomains}/{z}/{x}/{y}.png';
  assert.deepEqual(plain(A.urlsAt(list, 301, 384, 10)), ['https://t.example.com/mt0,mt1,mt2,mt3/10/301/384.png']);
  // a placeholder that is no option and no tile value is still an error, not a hole in an address
  big.url = 'https://t.example.com/{nope}/{z}/{x}/{y}.png';
  assert.throws(() => A.urlsAt(big, 150, 192, 9), /No value provided/);
});

// The default tile-layer options an address template may name, written out here as the table they were copied from:
// the three blocks Leaflet 1.9.4 makes a tile layer's options of, innermost first (the layer's, the grid layer's,
// the tile layer's). It is pinned here, the library being gone from the
// tree: the names are the app's side of the bargain now, and a user's address template naming one of them has to go on meaning the same thing.
const LAYER_DEFAULTS = 'options:{pane:"overlayPane",attribution:null,bubblingMouseEvents:!0}';
const GRID_DEFAULTS = 'options:{tileSize:256,opacity:1,updateWhenIdle:b.mobile,updateWhenZooming:!0,updateInterval:200,zIndex:1,bounds:null,minZoom:0,maxZoom:void 0,maxNativeZoom:void 0,minNativeZoom:void 0,noWrap:!1,pane:"tilePane",className:"",keepBuffer:2}';
const TILE_DEFAULTS = 'options:{minZoom:0,maxZoom:18,subdomains:"abc",errorTileUrl:"",zoomOffset:0,tms:!1,zoomReverse:!1,detectRetina:!1,crossOrigin:!1,referrerPolicy:!1}';

// Those three blocks read as a table: every name with the value the library gives it, innermost block first, so a
// name in two of them keeps the value of the last. The minified forms are the library's own ("!0" true, "!1" false,
// "void 0" nothing at all, and "b.mobile" the device's own answer).
function libDefaults() {
  const out = {};
  for (const block of [LAYER_DEFAULTS, GRID_DEFAULTS, TILE_DEFAULTS]) {
    for (const pair of block.replace(/^options:\{|\}$/g, '').split(',')) {
      const i = pair.indexOf(':'), name = pair.slice(0, i), raw = pair.slice(i + 1);
      out[name] = raw === '!0' ? true : raw === '!1' ? false : raw === 'void 0' ? undefined
        : raw === 'null' ? null : raw === 'b.mobile' ? 'the device\'s own answer'
          : /^"/.test(raw) ? raw.slice(1, -1) : Number(raw);
    }
  }
  return out;
}

test('an address is filled from the whole set of default tile-layer options, with the values the library gives them', () => {
  const mine = read('js/tiles.js').match(/const LIB_OPTIONS = \{[\s\S]*?\n  \};/)[0];
  const want = libDefaults();
  const names = Object.keys(want);
  assert.equal(names.length, 25, 'the three blocks name 25 options between them (pane, minZoom and maxZoom are in two)');
  for (const n of names) assert.match(mine, new RegExp('[{ ]' + n + ':'), 'js/tiles.js fills in ' + n);
  assert.equal((mine.match(/[A-Za-z]+:/g) || []).length, 25, 'and nothing else');

  // and the value of each one, read out of a filled-in address: a base map that names every option in its template.
  const app = offlineApp(), A = app.MB.tileAddress;
  A.retina = () => false;
  const named = names.filter(n => want[n] !== undefined); // (the two the library has no value for are an error there too)
  const spec = { kind: 'xyz', url: 'https://t.example.com/' + named.map(n => '{' + n + '}').join('/') + '/x.png', options: {} };
  const got = A.urlsAt(spec, 1, 2, 3)[0].slice('https://t.example.com/'.length, -'/x.png'.length).split('/');
  const device = String(app.MB.tileAddress.urlsAt({ kind: 'xyz', url: '{updateWhenIdle}', options: {} }, 1, 2, 3)[0]);
  named.forEach((n, i) => {
    // A word of subdomains is split into its letters before a plain tile layer's template ever sees it (its own
    // initialize does that) - and is not for a WMS layer, which has an initialize of its own.
    const expected = n === 'subdomains' ? 'a,b,c'
      : want[n] === 'the device\'s own answer' ? device : String(want[n]);
    assert.equal(got[i], expected, `{${n}} is filled in with the value the library gives it`);
  });
  assert.ok(device === 'true' || device === 'false', 'and the device\'s own answer is yes or no');
  const wms = { kind: 'wms', crs: '', url: 'https://w.example.com/{subdomains}/wms', options: { layers: 'a', format: 'image/png', transparent: false, version: '1.1.1' } };
  assert.equal(new URL(A.urlsAt(wms, 1, 2, 3)[0]).pathname, '/abc/wms', 'a WMS layer leaves that word a word');
  // the two the library carries with no value at all: naming one is the same error there as here
  for (const n of names.filter(k => want[k] === undefined)) {
    assert.throws(() => A.urlsAt({ kind: 'xyz', url: 'https://t.example.com/{' + n + '}.png', options: {} }, 1, 2, 3),
      /No value provided/, '{' + n + '} is no value to fill an address with');
  }
});

test('a name the tile layer takes as an option of its own is one however it is spelled', () => {
  const app = offlineApp();
  const is = app.MB.mapSources.isLibOption;
  // Deliberately stricter than the library, which looks a name up as it is written: a WMS parameter called
  // "Attribution" or "tileSize" from an imported file or a project would be sent to the server by the library, but
  // it reads as an attempt at the layer's own options and is dropped here. (The address work asks the same question
  // of a base map's own options, where every name is spelled as js/store.js writes it.)
  for (const k of ['attribution', 'Attribution', 'ATTRIBUTION', 'aTTriBUTion', 'tileSize', 'TILESIZE', 'tilesize', 'crs', 'CRS', 'uppercase', 'UPPERCASE']) {
    assert.equal(is(k), true, k + ' is an option of the layer');
  }
  for (const k of ['time', 'TIME', 'tiled', 'elevation', 'attributions', 'tile', 'cr', 'uppercase2']) {
    assert.equal(is(k), false, k + ' is a request parameter');
  }
  // and a name every object has is not one of them (the list is a list, not an object to look names up in)
  for (const k of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(is(k), false, k + ' is no option of the layer');
  }
  assert.equal(app.MB.mapSources.safeWmsParams({ Attribution: '<img onerror=alert(1)>', TILESIZE: '4096' }), null,
    'so neither reaches a server, or the credits');
});

/* ---------------------------------------------------------------- the device, as the address work reads it
 * Two values in an address are the device's own and nothing else: whether tiles are asked for at @2x, and the one
 * tile-layer option whose default is "is this a mobile device" ({updateWhenIdle}). They used to be two questions put
 * to the map library (Browser.retina, Browser.mobile); they are read here, so a device answered the wrong way is a
 * failure and not a quietly different address. js/tiles.js alone is enough for this: filling a template is all it is
 * asked to do. */

function tilesOnDevice(device) {
  const ctx = Object.assign({
    window: {}, Math, Date, navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    console: { warn() {}, log() {}, error() {} },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}
  }, device);
  vm.createContext(ctx);
  vm.runInContext(read('js/tiles.js'), ctx, { filename: 'js/tiles.js' });
  return ctx.window.MB.tileAddress;
}
const onDevice = (device, url) => tilesOnDevice(device).urlsAt({ kind: 'xyz', url, options: {} }, 3, 5, 7)[0];

test('a high-density screen is the one that asks for @2x tiles, as the map library decides it', () => {
  const url = 'https://t.example.com/{z}/{x}/{y}{r}.png';
  assert.equal(onDevice({ window: {} }, url), 'https://t.example.com/7/3/5.png', 'a device that says nothing of its density');
  assert.equal(onDevice({ window: { devicePixelRatio: 1 } }, url), 'https://t.example.com/7/3/5.png', 'an ordinary screen');
  assert.equal(onDevice({ window: { devicePixelRatio: 2 } }, url), 'https://t.example.com/7/3/5@2x.png', 'a retina screen');
  assert.equal(onDevice({ window: { devicePixelRatio: 1.5 } }, url), 'https://t.example.com/7/3/5@2x.png', 'and anything over 1, as the library has it');
  assert.equal(onDevice({ window: { devicePixelRatio: 3 } }, url), 'https://t.example.com/7/3/5@2x.png');
});

test('a template that names the option whose default is the device itself gets this device\'s answer', () => {
  // Leaflet 1.9.4's Browser.mobile: a device that reports a screen orientation, or one whose user agent says so.
  const url = 'https://t.example.com/{updateWhenIdle}/{z}/{x}/{y}.png';
  const at = v => 'https://t.example.com/' + v + '/7/3/5.png';
  assert.equal(onDevice({}, url), at('false'), 'a desktop browser');
  assert.equal(onDevice({ navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36' } }, url), at('true'),
    'a user agent that says "Mobile"');
  assert.equal(onDevice({ navigator: { userAgent: 'MOBILE' } }, url), at('true'), 'however it is spelled');
  assert.equal(onDevice({ orientation: 0 }, url), at('true'), 'a device that reports a screen orientation');
  assert.equal(onDevice({ orientation: 90 }, url), at('true'), 'whichever way up it is held');
  assert.equal(onDevice({ navigator: {} }, url), at('false'), 'and a browser that says nothing at all');
  // the base map's own option still wins over the device's answer, as it does for every other one
  const spec = { kind: 'xyz', url, options: { updateWhenIdle: true } };
  assert.equal(tilesOnDevice({}).urlsAt(spec, 3, 5, 7)[0], at('true'));
});

/* ---------------------------------------------------------------- downloading and deleting */

const DOWNLOAD = { bounds: [[40.6, -74.1], [40.75, -73.95]], zMin: 10, zMax: 13 };

for (const key of ['custom:tms', 'custom:big512']) {
  test(`a download of ${key} stores the addresses the map asks for, and deleting it takes them all back out`, async () => {
    const app = offlineApp();
    // an area of another base map, on ground of its own: the cache stays, so the delete below is what empties it
    app.use('custom:letters');
    await app.MB.offline.download({ name: 'Elsewhere', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
    const elsewhere = sorted(app.cached());
    app.use(key);
    const want = addressesOf(providerOf(key), DOWNLOAD.bounds, DOWNLOAD.zMin, DOWNLOAD.zMax, false);
    const job = await app.MB.offline.download(Object.assign({ name: 'Area' }, DOWNLOAD));
    assert.equal(job.failed, 0, 'nothing failed');
    assert.equal(job.done, want.length, 'one tile per address, over four levels');
    assert.deepEqual(sorted(app.cached()), sorted(new Set(elsewhere.concat(want))), 'every stored key is an address worked out by hand');
    assert.equal(app.MB.offline.areas.length, 2);

    await app.MB.offline.remove(app.MB.offline.areas.find(a => a.name === 'Area').id);
    assert.deepEqual(sorted(app.cached()), elsewhere, 'and its tiles are gone, the other area\'s untouched');
    assert.equal(app.MB.offline.areas.length, 1);
  });
}

test('deleting one of two overlapping areas keeps exactly what the other one covers', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  const p = providerOf('custom:big512');
  // different ground and different zoom ranges: neither the columns, nor the rows, nor the levels are the same
  const one = { name: 'West', bounds: [[40.6, -74.1], [40.75, -73.95]], zMin: 10, zMax: 12 };
  const two = { name: 'East', bounds: [[40.7, -74.0], [40.9, -73.85]], zMin: 11, zMax: 13 };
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

/* Two areas can hold the very same tile: one address can be configured twice, the same tiles can be configured at
 * two tile sizes, and a provider can be edited between two downloads. A tile is deleted only when no area that
 * stays holds that exact address, and an area is deleted by the addressing it was downloaded with. */

// A provider of the user's own, written inside the test: its address is what matters, the rest is the usual.
const provider = extra => Object.assign({ name: extra.id, type: 'xyz', subdomains: 'abc', maxZoom: 20, tileSize: 256, format: 'image/png', attribution: 'test fixture', key: '' }, extra);
const tick = () => new Promise(r => setTimeout(r));
const WEST = [[40.6, -74.1], [40.75, -73.95]], EAST = [[40.65, -74.0], [40.8, -73.85]];

/* A base map the app cannot work an address out for is not the one on screen either: the map shows the default in
 * its place and says so (js/store.js, MB.setBasemap). A download follows what is on screen, so that is what it
 * stores and what it is recorded under - storing the other one would fill the cache with pictures of a map the
 * user was never shown, and leave the view they were looking at with nothing. */
test('a download is of the base map really on screen, not of one the app could not draw', async () => {
  const app = offlineApp();
  app.use('constructor'); // a key that is a name of Object's own: a spec with no address template
  assert.equal(app.MB.canShowBaseMap(app.MB.baseMapSpec('constructor')), false, 'that base map cannot be drawn');
  const shown = app.MB.shownBasemap();
  assert.notEqual(shown, 'constructor', 'so the map is showing another one');

  await app.MB.offline.download({ name: 'x', bounds: WEST, zMin: 10, zMax: 10 });
  const areas = plain(app.MB.offline.areas);
  assert.equal(areas.length, 1, 'the area was downloaded');
  assert.equal(areas[0].basemap, shown, 'and is recorded under the base map that was on screen');
  assert.ok(app.fetched.length > 0, 'its tiles were fetched');
  assert.equal(app.MB.offline.job, null, 'and no download is left running');
});

test('a download with no addresses to ask for at all refuses in plain words', async () => {
  const app = offlineApp();
  // every base map off the table: nothing can be addressed, so there is nothing to store
  const can = app.MB.tileAddress.can;
  app.MB.tileAddress.can = () => false;
  try {
    await assert.rejects(() => app.MB.offline.download({ name: 'x', bounds: WEST, zMin: 10, zMax: 10 }),
      /This base map cannot be saved for offline use/);
  } finally { app.MB.tileAddress.can = can; }
  assert.deepEqual(plain(app.MB.offline.areas), [], 'and nothing is listed');
  assert.equal(app.MB.offline.job, null, 'and no download is left running');
});

test('two providers at one address: deleting one area leaves the other area every tile', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const url = 'https://tiles.example.com/shared/{z}/{x}/{y}.png';
  app.providers.push(provider({ id: 'dupa', url }), provider({ id: 'dupb', url }));
  app.use('custom:dupa');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  app.use('custom:dupb');
  await O.download({ name: 'B', bounds: EAST, zMin: 11, zMax: 12 });
  const theirs = addressesOf(app.providers.find(p => p.id === 'dupb'), EAST, 11, 12, false);
  const mine = addressesOf(app.providers.find(p => p.id === 'dupa'), WEST, 10, 11, false);
  assert.ok(mine.some(u => theirs.includes(u)), 'the two areas do share tiles');

  assert.equal(await O.remove(O.areas.find(a => a.name === 'A').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'the other area keeps every tile it holds');
});

test('one address at two tile sizes: deleting the 512 px area leaves the 256 px one every tile', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const url = 'https://tiles.example.com/either/{z}/{x}/{y}.png';
  app.providers.push(provider({ id: 'px256', url }), provider({ id: 'px512', url, tileSize: 512 }));
  app.use('custom:px512');
  await O.download({ name: 'Big', bounds: WEST, zMin: 11, zMax: 12 });  // 512 px tiles: levels 10 and 11
  app.use('custom:px256');
  await O.download({ name: 'Small', bounds: WEST, zMin: 10, zMax: 11 }); // the very same levels, the same tiles
  const theirs = addressesOf(app.providers.find(p => p.id === 'px256'), WEST, 10, 11, false);
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'both downloads are the same addresses');

  assert.equal(await O.remove(O.areas.find(a => a.name === 'Big').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'nothing of the 256 px area was taken');
});

test('a provider edited between two downloads: each area is deleted by the addressing it was downloaded with', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = provider({ id: 'grew', url: 'https://tiles.example.com/grew/{z}/{x}/{y}.png' });
  app.providers.push(p);
  app.use('custom:grew');
  await O.download({ name: 'Old', bounds: WEST, zMin: 10, zMax: 12 }); // 256 px: levels 10, 11, 12
  const asDownloaded = addressesOf(p, WEST, 10, 12, false);
  assert.deepEqual(sorted(app.cached()), sorted(new Set(asDownloaded)));

  p.tileSize = 512; // the user edits the provider: the same ground, twice the tile
  await O.download({ name: 'New', bounds: WEST, zMin: 11, zMax: 12 }); // levels 10 and 11, the same addresses
  const theirs = addressesOf(Object.assign({}, p), WEST, 11, 12, false);
  assert.ok(theirs.every(u => asDownloaded.includes(u)), 'the newer area holds tiles the older one holds too');

  assert.equal(await O.remove(O.areas.find(a => a.name === 'Old').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'only the level the older area had to itself is gone');
  assert.ok(asDownloaded.some(u => !app.cached().includes(u)), 'and that level really was deleted');
});

test('the areas that stay are protected by what they were stored under, not by the provider as it is now', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = provider({ id: 'moves', url: 'https://tiles.example.com/one/{z}/{x}/{y}.png' });
  app.providers.push(p);
  app.use('custom:moves');
  await O.download({ name: 'Old', bounds: WEST, zMin: 10, zMax: 12 });
  const old = O.areas[0];
  await O.download({ name: 'New', bounds: WEST, zMin: 11, zMax: 12 });
  const theirs = addressesOf(p, WEST, 11, 12, false);

  p.url = 'https://tiles.example.com/two/{z}/{x}/{y}.png'; // the provider is edited after both downloads
  assert.equal(await O.remove(old.id), 'deleted');
  assert.ok(theirs.every(u => app.cached().includes(u)), 'the area that stays keeps every tile it was stored with');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'and the deleted area\'s own are gone');
});

test('a provider\'s address edited, or the provider removed: the area\'s own tiles are still found', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = provider({ id: 'moved', url: 'https://tiles.example.com/here/{z}/{x}/{y}.png' });
  app.providers.push(p);
  app.use('custom:moved');
  await O.download({ name: 'Mine', bounds: WEST, zMin: 10, zMax: 11 });
  p.url = 'https://tiles.example.com/there/{z}/{x}/{y}.png'; // the provider now points somewhere else
  assert.equal(await O.remove(O.areas[0].id), 'deleted');
  assert.deepEqual(app.cached(), [], 'the tiles it did store are the ones deleted');

  // the same once the provider itself is gone
  app.providers.push(provider({ id: 'gone', url: 'https://tiles.example.com/gone/{z}/{x}/{y}.png' }));
  app.use('custom:gone');
  await O.download({ name: 'Last', bounds: WEST, zMin: 10, zMax: 11 });
  const stored = sorted(app.cached());
  assert.ok(stored.length > 3);
  app.providers.splice(app.providers.findIndex(x => x.id === 'gone'), 1);
  assert.equal(await O.remove(O.areas[0].id), 'deleted');
  assert.deepEqual(app.cached(), [], 'its addressing went with the area, so its tiles are found anyway');
});

test('an area downloaded on a high-density screen is found again on an ordinary one', async () => {
  const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
  A.retina = () => true;
  app.use('custom:letters'); // an area of another base map, so the cache itself stays when the first one goes
  await O.download({ name: 'Other', bounds: EAST, zMin: 10, zMax: 11 });
  const theirs = addressesOf(providerOf('custom:letters'), EAST, 10, 11, true); // (no {r} in its address)
  app.use('custom:retina');
  await O.download({ name: 'Sharp', bounds: WEST, zMin: 10, zMax: 11 });
  const mine = addressesOf(providerOf('custom:retina'), WEST, 10, 11, true);
  assert.ok(mine.every(u => u.includes('@2x')), 'the @2x tiles are the ones the map asks for there');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(mine.concat(theirs))), 'and the ones stored');
  const sharp = O.areas.find(a => a.name === 'Sharp');
  assert.equal(sharp.spec.retina, true, 'the record says which screen it was stored on');

  A.retina = () => false; // another monitor, another day
  assert.equal(await O.remove(sharp.id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'its own tiles are the ones deleted');
});

test('a delete is refused while a download is running, and the download keeps everything it fetched', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const a = O.areas[0];

  const release = app.hold(); // tile requests stop part-way through the second download
  const running = O.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  assert.ok(O.job, 'a download is in flight');
  // raced against a wait of its own, and the download let go either way: a delete that queued behind it would
  // answer only once it was over, and would leave this test waiting for an answer that never came
  const asked = O.remove(a.id);
  const said = await Promise.race([asked, new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'busy', 'the delete is refused, and says so');
    assert.equal(O.areas.length, 1, 'the area is still listed');
  } finally {
    release();
    await running;
    await asked;
  }

  const p = providerOf('custom:letters');
  const want = new Set(addressesOf(p, WEST, 10, 11, false).concat(addressesOf(p, EAST, 10, 12, false)));
  assert.deepEqual(sorted(app.cached()), sorted(want), 'both areas hold every tile of theirs');
  assert.equal(O.areas.length, 2);
  // and once it is done the delete goes through
  assert.equal(await O.remove(a.id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(addressesOf(p, EAST, 10, 12, false))));
});

// A WMS area, the whole way round: downloaded, found again and deleted by addresses this module works out - which
// is how every other base map is treated, and was not how a WMS one was treated before the box of ground became the
// app's own arithmetic. Written out because nothing else here downloads one: a WMS source that answered "no address
// can be worked out for me" would still pass every test above.
test('a WMS area is downloaded, found again and deleted like any other', async () => {
  const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
  app.use('custom:wms111');
  const spec = A.spec('custom:wms111');
  assert.equal(A.can(spec), true, 'a WMS base map has addresses to work out');
  const want = sorted(new Set(Array.from(A.urls(spec, WEST, 10, 11)).map(named)));
  assert.ok(want.length > 3, 'the area covers several tiles');
  await O.download({ name: 'WMS', bounds: WEST, zMin: 10, zMax: 11 });
  assert.deepEqual(sorted(app.cached()), want, 'every tile of it was stored under the address it was fetched with');
  assert.equal(O.areas.length, 1);
  assert.equal(O.areas[0].tiles, want.length, 'and the record says how many');
  // every address it holds is a WMS request for a box of ground, not a column and a row
  assert.ok(app.cached().every(u => /[?&]bbox=[-\d.,]+$/.test(u)), 'each one carries the box of ground it covers');
  assert.equal(await O.remove(O.areas[0].id), 'deleted', 'and the delete finds them');
  assert.deepEqual(app.cached(), [], 'every one of them');
});

test('a WMS area is protected from another area\'s delete, whichever base map is on screen', async () => {
  const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
  // The same ground under two base maps, one of them WMS: deleting the other must leave the WMS area's own tiles,
  // which means its addresses have to be worked out while another base map is the one on screen.
  app.use('custom:wms111');
  await O.download({ name: 'WMS', bounds: WEST, zMin: 10, zMax: 10 });
  const wms = sorted(app.cached());
  app.use('custom:letters');
  await O.download({ name: 'Plain', bounds: WEST, zMin: 10, zMax: 10 });
  const plain = O.areas.find(a => a.name === 'Plain');
  assert.equal(await O.remove(plain.id), 'deleted');
  assert.deepEqual(sorted(app.cached()), wms, 'the WMS area kept every tile, with another base map on screen');
  // and its addresses really were worked out off screen (the same ones it was downloaded with)
  const kept = await O.addresses(O.areas);
  assert.deepEqual(sorted(kept), wms);
});

test('two WMS areas over the same ground: deleting one leaves the other every tile', async () => {
  const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
  // Two areas of one WMS base map, overlapping: the delete must look at what the areas that stay hold, exactly as it
  // does for every other kind. A prune that ignored its keepers would pass every WMS test above.
  app.use('custom:wms111');
  await O.download({ name: 'West', bounds: WEST, zMin: 10, zMax: 11 });
  await O.download({ name: 'East', bounds: EAST, zMin: 10, zMax: 12 });
  const spec = A.spec('custom:wms111');
  const west = new Set(Array.from(A.urls(spec, WEST, 10, 11)).map(named));
  const east = new Set(Array.from(A.urls(spec, EAST, 10, 12)).map(named));
  const shared = Array.from(west).filter(u => east.has(u));
  assert.ok(shared.length > 0, 'the two areas really hold tiles in common');
  assert.deepEqual(sorted(app.cached()), sorted(new Set([...west, ...east])), 'both areas hold every tile of theirs');

  assert.equal(await O.remove(O.areas.find(a => a.name === 'West').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(east), 'the east area kept every tile, the shared ones included');
  for (const u of shared) assert.ok(app.cached().includes(u), 'a tile both areas covered is still there: ' + u);
  assert.equal(await O.remove(O.areas[0].id), 'deleted', 'and with nothing left to protect them they go');
  assert.deepEqual(app.cached(), []);
});

/* A provider that covers a box of ground and names {bounds} in its address: the map library holds that coverage as an
 * object of its own, so the tile the map asks for is ".../[object Object]/...". The area's own record has to carry
 * the coverage too, or a delete works out ".../null/..." and leaves every tile behind. */

const BOUNDED = [
  { id: 'bxyz', name: 'Bounded plain tiles', type: 'xyz', url: 'https://tiles.example.com/b/{bounds}/{z}/{x}/{y}.png',
    subdomains: 'abc', maxZoom: 19, tileSize: 256, key: '', attribution: 'test fixture', bounds: [[40.4, -74.3], [41, -73.6]] },
  { id: 'bquad', name: 'Bounded quadkey', type: 'xyz', url: 'https://tiles.example.com/q/{bounds}/{q}.jpeg',
    subdomains: 'abc', maxZoom: 19, tileSize: 256, key: '', attribution: 'test fixture', bounds: [[40.4, -74.3], [41, -73.6]] }
];

for (const p of BOUNDED) {
  test(`${p.name} with {bounds} in its address: downloaded, found again, deleted and protected`, async () => {
    const app = offlineApp(), O = app.MB.offline, A = app.MB.tileAddress;
    app.providers.push(JSON.parse(JSON.stringify(p)));
    const key = 'custom:' + p.id;
    app.use(key);
    // what the map asks for: the library fills {bounds} with its own coverage object, which has no text of its own
    const want = sorted(new Set(Array.from(A.urls(A.spec(key), WEST, 10, 11)).map(named)));
    assert.ok(want.length > 3, 'the area covers several tiles');
    assert.ok(want.every(u => u.includes('[object%20Object]')), 'and every address carries the coverage as the library writes it');

    await O.download({ name: 'Bounded', bounds: WEST, zMin: 10, zMax: 11 });
    assert.deepEqual(sorted(app.cached()), want, 'every tile was stored under the address the map asks for');
    const area = O.areas[0];
    assert.deepEqual(plain(area.spec.bounds), p.bounds, 'the area records the coverage its addresses were worked out with');
    assert.equal(/key/i.test(JSON.stringify(area.spec.bounds)), false, 'and nothing else');

    // found again by the record alone: this provider is gone from the device, and the addresses are still the
    // downloaded ones (which is what the record is for)
    const gone = JSON.parse(JSON.stringify(area));
    const [taken] = app.providers.splice(app.providers.findIndex(q => q.id === p.id), 1);
    assert.deepEqual(sorted(Array.from(O.areaUrls(gone)).map(named)), want, 'the area is addressed by what it holds');
    app.providers.push(taken);

    // and it protects its own tiles from another area's delete, then goes with its own
    app.use('custom:letters');
    await O.download({ name: 'Plain', bounds: WEST, zMin: 10, zMax: 10 });
    assert.equal(await O.remove(O.areas.find(a => a.name === 'Plain').id), 'deleted');
    assert.deepEqual(sorted(app.cached()), want, 'the bounded area kept every tile');
    assert.equal(await O.remove(O.areas[0].id), 'deleted', 'and its own delete finds them');
    assert.deepEqual(app.cached(), [], 'every one of them');
  });
}

test('a WMS area is only deleted while its own base map is on screen, and says so', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // Its tiles are addressed by the provider as it stands now and by nothing kept with the area (addressing), so the
  // base map being up is the user's own sign that the two still agree: the record and the tiles are left alone.
  app.use('custom:letters');
  await O.download({ name: 'Plain', bounds: WEST, zMin: 10, zMax: 11 });
  const stored = sorted(app.cached());
  O.areas.push({ id: 'wms', name: 'WMS area', bounds: WEST, zMin: 10, zMax: 11, basemap: 'custom:wms111', basemapName: 'WMS 1.1.1 web mercator', tiles: 4, failed: 0, bytes: 40, dataCells: 0, created: Date.now(), addr: 2 });
  O.save();
  assert.equal(await O.remove('wms'), 'onscreen', 'the delete asks for that base map first');
  assert.equal(O.areas.length, 2, 'and the record is still listed');
  assert.deepEqual(sorted(app.cached()), stored, 'the other area is untouched');
});

test('an area whose tiles have no address at all says they could not be found', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // An area from before the stamp whose provider is gone: nothing says where its tiles are, so the record goes and
  // they stay. (A second area keeps the cache, which is deleted outright once nothing is listed.)
  app.use('custom:letters');
  await O.download({ name: 'Plain', bounds: WEST, zMin: 10, zMax: 11 });
  const stored = sorted(app.cached());
  O.areas.push(oldArea('lost', 'custom:no-such-provider', WEST, 10, 11));
  O.save();
  assert.equal(await O.remove('lost'), 'kept', 'the delete says the tiles were kept');
  assert.equal(O.areas.length, 1, 'and the record is gone all the same');
  assert.deepEqual(sorted(app.cached()), stored, 'the other area is untouched');
  assert.equal(await O.remove(O.areas[0].id), 'deleted', 'an area that can be addressed says the other thing');
});

/* One at a time: a download, a delete and the one-off clean-up all change the same cache, and none of them may act
 * on what it found there with another of them in between. */

test('a download asked for while a delete is at work waits for it, and is recorded as what it really holds', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = providerOf('custom:letters');
  app.use('custom:letters');
  await O.download({ name: 'Old', bounds: WEST, zMin: 10, zMax: 12 });
  const id = O.areas[0].id;
  const stored = addressesOf(p, WEST, 10, 12, false);
  assert.ok(stored.length > 8, 'a few tiles to delete: ' + stored.length);

  // the delete is not awaited, and the download is asked for while its prune is still going
  const deleting = O.remove(id);
  const job = await O.download({ name: 'New', bounds: WEST, zMin: 10, zMax: 12 });
  assert.equal(await deleting, 'deleted');
  assert.equal(job.done, stored.length, 'the download stored every tile of its own');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(stored)), 'and the cache holds exactly them');
  assert.equal(O.areas.length, 1);
  assert.equal(O.areas[0].tiles, job.done, 'the record says what the cache really holds');
});

test('one window deleting while another downloads the same view: the record is what the cache really holds', async () => {
  const one = offlineApp(), two = offlineApp(one.device); // two windows of the app on one device
  one.use('custom:letters'); two.use('custom:letters');
  const p = providerOf('custom:letters');
  await one.MB.offline.download({ name: 'Old', bounds: WEST, zMin: 10, zMax: 12 });
  const stored = addressesOf(p, WEST, 10, 12, false);
  assert.ok(stored.length > 8, 'a few tiles to delete: ' + stored.length);

  const deleting = one.MB.offline.remove(one.MB.offline.areas[0].id); // not awaited: its tiles are still going
  const job = await two.MB.offline.download({ name: 'New', bounds: WEST, zMin: 10, zMax: 12 });
  assert.equal(await deleting, 'deleted');
  assert.equal(job.done, stored.length, 'the other window stored every tile itself');
  assert.deepEqual(sorted(one.cache.keysOf(CACHE)), sorted(new Set(stored)), 'and the cache holds exactly them');
  two.MB.offline.read();
  assert.equal(two.MB.offline.areas[0].tiles, job.done, 'the record says what the cache holds');
});

test('a download in another window of the app stops a delete here', async () => {
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  two.MB.offline.read();
  const id = two.MB.offline.areas[0].id;

  const release = one.hold(); // the download in the first window stops part-way
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  // raced against a wait of its own: a delete that queued behind that download instead of refusing would answer
  // only when the download was over, which is the whole of what is wrong with not seeing it
  const said = await Promise.race([two.MB.offline.remove(id), new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  assert.equal(said, 'busy', 'the other window sees it and refuses, as it does its own');
  assert.equal(two.MB.offline.areas.length, 1, 'and nothing was deleted');
  release();
  await running;
  assert.equal(await two.MB.offline.remove(id), 'deleted', 'once it is done the delete goes through');
});

test('a download canceled while another window fills the very first area touches nothing of it', async () => {
  // Nothing is listed yet, so a look for a cache left standing empty would delete the one the other window is
  // filling. That look waits for the lock, and a wait given up must not fall back to working without it: both are
  // on the side where a mistake deletes a user's map.
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  const p = providerOf('custom:letters');
  const want = addressesOf(p, WEST, 10, 11, false);

  const release = one.hold(); // the first area of all, still being fetched
  const first = one.MB.offline.download({ name: 'First', bounds: WEST, zMin: 10, zMax: 11 });
  await tick();
  assert.equal(two.MB.offline.areas.length, 0, 'nothing is listed anywhere yet');

  // and a window whose own clean-up is still to come, which would delete a cache holding nothing listed: it may
  // only do that with the lock, which the window downloading holds
  one.device.ls.delete('gengis.offline.addr');
  const three = offlineApp(one.device);
  three.use('custom:letters');

  const waiting = two.MB.offline.download({ name: 'Second', bounds: EAST, zMin: 10, zMax: 11 });
  await tick();
  two.MB.offline.cancel();
  await waiting; // the user is told at once (see the test below): the look is still to come
  release();

  const job = await first;
  await two.MB.offline.looking;
  await three.MB.offline.ready;
  assert.equal(job.done, want.length, 'the other window stored every tile of its area');
  assert.equal(one.cache.stores.has(CACHE), true, 'the cache it filled is still there');
  assert.deepEqual(sorted(one.cache.keysOf(CACHE)), sorted(new Set(want)), 'with every tile in it');
  one.MB.offline.read();
  assert.deepEqual(one.MB.offline.areas.map(a => a.name), ['First'], 'and one area is listed: the one downloaded');
});

test('a download canceled while it waits says so at once, whatever the other window is doing', async () => {
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });

  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  const waiting = two.MB.offline.download({ name: 'C', bounds: EAST, zMin: 10, zMax: 11 });
  await tick();
  two.MB.offline.cancel();

  // raced against a wait of its own: the word "canceled" is the user's answer to their own click, and the look for
  // an empty cache - which waits for a lock the other window holds - is not theirs to wait for
  const said = await Promise.race([waiting.then(j => (j.cancelled ? 'canceled' : 'done')),
    new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'canceled', 'the answer comes while the other window is still downloading');
  } finally {
    release();
    await running;
    await waiting;
    await two.MB.offline.looking;
  }
});

test('the look an empty cache gets after a cancel keeps its failure to itself', async () => {
  // The look happens after the user has been told their download was canceled, so nothing is left to carry a
  // failure of it: unnamed, it would be an unhandled rejection - the browser's own report, with the message and the
  // stack and whatever address either of them holds. (The look itself swallows what the cache does, so the failure
  // is put there by hand: what is pinned here is that one cannot escape.)
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  const waiting = two.MB.offline.download({ name: 'C', bounds: EAST, zMin: 10, zMax: 11 });
  await tick();
  two.MB.offline.dropEmptyCache = async () => {
    const e = new Error('Cache has failed for tiles.example.com/letters/10/300/384.png?key=secret-key');
    e.name = 'InvalidStateError';
    throw e;
  };
  two.MB.offline.cancel();

  const job = await waiting;
  assert.equal(job.cancelled, true, 'the download still answers for itself');
  release();
  await running;
  await two.MB.offline.looking; // whatever happened in there, it is over and nothing was thrown into the page
  const said = two.logs.join(' | ');
  assert.ok(said.includes('Offline areas: canceled download'), 'the failure is named: ' + said);
  assert.ok(!said.includes('secret-key') && !said.includes('tiles.example.com'), 'with no address in it: ' + said);
});

test('the clean-up of a start runs once, not once per way of taking the lock', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.ready;
  app.storage.delete('gengis.offline.addr'); // a device with the clean-up still to do
  let runs = 0;
  const migrate = O.migrate.bind(O);
  O.migrate = async (...a) => { runs += 1; return migrate(...a); };
  O.init();
  await O.ready;
  assert.equal(runs, 1, 'the clean-up ran once');
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'and counted as done');
});

test('a window opened while another downloads can still answer for itself', async () => {
  // The start-up clean-up waits for the same lock a download holds. Given a turn of this window's chain to wait in,
  // it would hold that turn for the whole of the other window's download - and a delete asked meanwhile would sit
  // behind it, neither refused nor done, until that download ended.
  const one = offlineApp();
  one.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();

  // the second window is opened now, with that download under way
  const two = offlineApp(one.device);
  two.use('custom:letters');
  const id = two.MB.offline.areas[0].id;
  const asked = two.MB.offline.remove(id);
  const said = await Promise.race([asked, new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'busy', 'the delete is answered, not left waiting for the other window');
    assert.equal(two.MB.offline.areas.length, 1, 'and nothing was deleted');
  } finally {
    release();
    await running;
    await asked;
  }
  assert.equal(await two.MB.offline.remove(id), 'deleted', 'and once that download is over it goes through');
});

test('a window opened while another downloads answers for itself even with the clean-up still to run', async () => {
  const one = offlineApp();
  one.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();

  // the device's marker taken away, so the window opened next really has a clean-up to do: it waits for the lock
  // the download holds, but it waits there on its own and not in the way of anything this window is asked for
  one.device.ls.delete('gengis.offline.addr');
  const two = offlineApp(one.device);
  two.use('custom:letters');
  const id = two.MB.offline.areas[0].id;
  const asked = two.MB.offline.remove(id);
  const said = await Promise.race([asked, new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'busy', 'the delete is answered while the clean-up is still waiting its turn');
  } finally {
    release();
    await running;
    await asked;
  }
  await two.MB.offline.ready;
  assert.equal(one.device.ls.get('gengis.offline.addr'), '2', 'and the clean-up still ran, once the lock was free');
  assert.equal(await two.MB.offline.remove(id), 'deleted');
});

test('a download canceled while it waits for another window leaves the turn as well as the job', async () => {
  // The job is let go of at once, but its turn was still waiting for the lock that other window's download holds:
  // a delete behind it in the chain would be answered only when that download ended - and then carried out, with
  // nothing said in between.
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  two.MB.offline.read();
  const id = two.MB.offline.areas[0].id;

  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  const waiting = two.MB.offline.download({ name: 'C', bounds: EAST, zMin: 10, zMax: 11 });
  await tick();
  two.MB.offline.cancel();
  await tick(); // the user's next click comes after the cancel has settled, not in the same turn of the page

  const asked = two.MB.offline.remove(id);
  const said = await Promise.race([asked, new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'busy', 'the delete is answered: the other window is still downloading');
    assert.equal(two.MB.offline.areas.length, 1, 'and nothing was deleted');
  } finally {
    release();
    await running;
    await asked;
    await waiting;
  }
  assert.equal((await waiting).done, 0, 'the canceled download stored nothing');
  assert.equal(await two.MB.offline.remove(id), 'deleted', 'and once the download is over the delete goes through');
});

test('with the browser refusing its locks, the clean-up still takes this window\'s turn', async () => {
  // The lock is what keeps the clean-up from running beside another window's work; refused, the chain is the only
  // mutual exclusion left, and a download of this window's must wait for the clean-up in it rather than start
  // halfway through it.
  const app = offlineApp(newDevice({ locks: 'refused' })), O = app.MB.offline;
  app.use('custom:letters');
  await O.ready; // (the clean-up this window did when it opened)
  app.storage.delete('gengis.offline.addr'); // a device with the clean-up still to do
  const seen = []; // wrapped after that one, so only the clean-up of the start below is recorded
  const migrate = O.migrate.bind(O), fill = O.fill.bind(O);
  O.migrate = async (...a) => { seen.push('clean-up'); const out = await migrate(...a); seen.push('clean-up done'); return out; };
  O.fill = async (...a) => { seen.push('download'); return fill(...a); };

  O.init();
  const job = await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  await O.ready;
  assert.deepEqual(seen, ['clean-up', 'clean-up done', 'download'], 'the download waited for the clean-up');
  assert.ok(job.done > 0, 'and then ran');
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'the clean-up counted as done');
});

test('with no Web Locks at all, the clean-up takes this window\'s turn too', async () => {
  const app = offlineApp(newDevice({ locks: 'none' })), O = app.MB.offline;
  app.use('custom:letters');
  await O.ready;
  app.storage.delete('gengis.offline.addr');
  const seen = [];
  const migrate = O.migrate.bind(O), fill = O.fill.bind(O);
  O.migrate = async (...a) => { seen.push('clean-up'); const out = await migrate(...a); seen.push('clean-up done'); return out; };
  O.fill = async (...a) => { seen.push('download'); return fill(...a); };

  O.init();
  const job = await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  await O.ready;
  assert.deepEqual(seen, ['clean-up', 'clean-up done', 'download'], 'the download waited for the clean-up');
  assert.ok(job.done > 0);
});

test('the clean-up asks for no lock at all once the device is marked as done', async () => {
  // Every start after the first would otherwise wait for that lock - which, in a window opened while another
  // downloads, is the whole of that download.
  const app = offlineApp(), O = app.MB.offline;
  await O.ready;
  const asked = [];
  const real = app.device.locks.request;
  app.device.locks.request = (name, optsOrFn, maybeFn) => { asked.push(name); return real(name, optsOrFn, maybeFn); };
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'the device is marked as done by the first start');
  O.init();
  await O.ready;
  assert.deepEqual(asked, [], 'nothing was asked of the lock manager');
  app.device.locks.request = real;
});

test('canceling a download stops the tiles already in flight', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  const release = app.hold(); // the tiles in flight are held part-way
  const running = O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 12 });
  await tick();
  assert.ok(app.fetched.length > 0, 'tiles were asked for');
  const signals = app.signals.filter(Boolean);
  assert.ok(signals.length > 0 && signals.every(sig => !sig.aborted), 'and none of them was given up on yet');
  O.cancel();
  assert.ok(signals.every(sig => sig.aborted), 'the cancel stops the ones in flight rather than waiting for them');
  release();
  const job = await running;
  assert.equal(job.cancelled, true);
});

test('a delete and the download after it keep their order even with the clean-up still to run', async () => {
  // Both are asked for in one turn of the page, before the clean-up has had its own: the delete took its place in
  // the chain first and keeps it.
  const app = offlineApp(), O = app.MB.offline, p = providerOf('custom:letters');
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const id = O.areas[0].id;
  const want = addressesOf(p, WEST, 10, 11, false);
  app.storage.delete('gengis.offline.addr');
  O.init(); // the window as it is at start-up, with the clean-up still to come

  const deleting = O.remove(id);
  const again = O.download({ id, name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  assert.equal(await deleting, 'deleted', 'the delete was asked for first, so it is the first to happen');
  const job = await again;
  assert.equal(job.done, want.length, 'and the download that followed stored every tile itself');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(want)), 'the cache holds exactly what the area holds');
  await O.ready;
});

test('a download canceled while it waits for another window lets go of the job at once', async () => {
  // Until it is let go, the window refuses everything the user asks for next - a download with "A download is
  // already running", a delete as busy - for as long as the other window's download lasts.
  const one = offlineApp(), two = offlineApp(one.device);
  one.use('custom:letters'); two.use('custom:letters');
  await one.MB.offline.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  two.MB.offline.read();

  const release = one.hold();
  const running = one.MB.offline.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  const waiting = two.MB.offline.download({ name: 'C', bounds: EAST, zMin: 10, zMax: 11 });
  await tick();
  assert.ok(two.MB.offline.job, 'the second window has a download waiting for the first');

  two.MB.offline.cancel();
  assert.equal(two.MB.offline.job, null, 'canceled before it began: the job is let go there and then');
  const second = two.MB.offline.download({ name: 'D', bounds: WEST, zMin: 12, zMax: 12 }); // not refused by the one just canceled
  release();
  await running;
  const stopped = await waiting;
  assert.equal(stopped.done, 0, 'the canceled download stored nothing');
  const job = await second;
  assert.ok(job.done > 0, 'and the one asked for after it ran');
  two.MB.offline.read();
  assert.deepEqual(two.MB.offline.areas.map(a => a.name), ['A', 'B', 'D'],
    'the areas that were really downloaded are listed - the first window\'s two and this window\'s - and the canceled one is not');
});

test('a delete and the re-download that follows it in one turn of the page happen in that order', async () => {
  const app = offlineApp(), O = app.MB.offline, p = providerOf('custom:letters');
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const id = O.areas[0].id;
  const want = addressesOf(p, WEST, 10, 11, false);

  // both asked for in the same turn, as a Delete and then a Download view are
  const deleting = O.remove(id);
  const again = O.download({ id, name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  assert.equal(await deleting, 'deleted', 'the delete was asked for first, so it is the first to happen');
  const job = await again;
  assert.equal(job.done, want.length, 'and the download that followed stored every tile itself');
  assert.equal(O.areas.length, 1, 'the area is there, downloaded again');
  assert.equal(O.areas[0].tiles, want.length, 'with every tile it says it has');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(want)));
});

test('two deletes and a download asked for in one turn of the page all happen, in that order', async () => {
  const app = offlineApp(), O = app.MB.offline, p = providerOf('custom:letters');
  const FAR = [[41.5, -73.0], [41.7, -72.8]];
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  await O.download({ name: 'B', bounds: FAR, zMin: 10, zMax: 11 });
  const a = O.areas.find(x => x.name === 'A').id, b = O.areas.find(x => x.name === 'B').id;

  const dA = O.remove(a), dB = O.remove(b), dC = O.download({ name: 'C', bounds: EAST, zMin: 10, zMax: 11 });
  assert.equal(await dA, 'deleted', 'the first delete');
  assert.equal(await dB, 'deleted', 'the second one too, rather than being told a download is running');
  const job = await dC;
  assert.equal(job.failed, 0);
  assert.deepEqual(plain(O.areas.map(x => x.name)), ['C'], 'and the download that followed them is the one area left');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(addressesOf(p, EAST, 10, 11, false))), 'holding its own tiles and nothing else');
});

for (const kind of ['none', 'refused']) {
  test(`a browser with ${kind === 'none' ? 'no lock to share between windows' : 'a lock it will not give out'}: this window still takes its turns one at a time`, async () => {
    const app = offlineApp(newDevice({ locks: kind })), O = app.MB.offline, p = providerOf('custom:letters');
    app.use('custom:letters');
    await O.ready;
    assert.deepEqual(app.logs, [], 'the clean-up ran without a word about it');
    assert.equal(app.storage.get('gengis.offline.addr'), '2', 'and finished');

    await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
    const want = addressesOf(p, WEST, 10, 11, false);
    assert.deepEqual(sorted(app.cached()), sorted(new Set(want)), 'a download works as it does anywhere');

    // and a download asked for while a delete is at work still waits for it: this window's own chain is the whole
    // of the ordering here, and without it the record would say more than the cache holds
    const deleting = O.remove(O.areas[0].id);
    const job = await O.download({ name: 'B', bounds: WEST, zMin: 10, zMax: 11 });
    assert.equal(await deleting, 'deleted');
    assert.equal(job.done, want.length, 'the download stored every tile itself');
    assert.equal(O.areas[0].tiles, job.done, 'and the record says what the cache holds');
    assert.deepEqual(sorted(app.cached()), sorted(new Set(want)));
  });
}

test('a delete asked for while a download is running is refused and touches nothing', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const a = O.areas[0];
  const release = app.hold();
  const running = O.download({ name: 'B', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  // raced against a wait of its own: a delete that queued behind the download instead of answering would say
  // nothing until the download was over, which is what a user would see as the app ignoring the button
  const asked = O.remove(a.id);
  const said = await Promise.race([asked, new Promise(r => setTimeout(() => r('left waiting'), 300))]);
  try {
    assert.equal(said, 'busy', 'a download can run for minutes: the delete is refused, not queued');
    assert.equal(O.areas.length, 1, 'and the area is still listed');
  } finally { // (the download is let go whatever the answer was, so nothing is left hanging either way)
    release();
    await running;
    await asked;
  }
  assert.equal(await O.remove(a.id), 'deleted', 'once it is done the delete goes through');
});

test('a download and a delete wait for the one-off clean-up before they touch the cache', async () => {
  const app = offlineApp(), O = app.MB.offline;
  await oldDevice(app, [oldArea('big', 'custom:big512', BOX, 10, 12)], oldAddressesOf(providerOf('custom:big512'), BOX, 10, 12, SCREEN));
  const marker = [];
  app.cache.setBetween(async what => { if (what === 'put' || what === 'delete') marker.push(what + ':' + (app.storage.get('gengis.offline.addr') || 'not yet')); });
  O.init(); // the clean-up starts
  app.use('custom:letters');
  const asked = O.download({ name: 'New', bounds: WEST, zMin: 10, zMax: 11 }); // asked for at once
  await assert.rejects(() => O.download({ name: 'Another', bounds: EAST, zMin: 10, zMax: 11 }),
    /A download is already running/, 'and a second one is refused while the first waits its turn');
  const job = await asked;
  await O.ready;
  app.cache.setBetween(null);
  assert.ok(marker.some(m => m === 'delete:not yet'), 'the clean-up was at work');
  assert.ok(marker.filter(m => m.startsWith('put:')).every(m => m === 'put:2'), 'and nothing was stored before it was done: ' + marker.join(' '));
  assert.equal(job.failed, 0);
  assert.deepEqual(sorted(app.cached()), sorted(new Set(addressesOf(providerOf('custom:letters'), WEST, 10, 11, false))), 'the download kept everything it fetched');
});

test('one address spelled two ways is one tile: a delete never takes another area\'s by the spelling', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // The cache names an entry by the parsed address: the host in lower case, the default port dropped, a space
  // written as %20. Two providers that spell one address differently are the same tiles.
  app.providers.push(
    provider({ id: 'loud', url: 'https://DUP.example.com/my tiles/{z}/{x}/{y}.png' }),
    provider({ id: 'quiet', url: 'https://dup.example.com:443/my%20tiles/{z}/{x}/{y}.png' })
  );
  app.use('custom:loud');
  await O.download({ name: 'Loud', bounds: WEST, zMin: 10, zMax: 11 });
  const mine = app.cached();
  assert.ok(mine.length > 3 && mine.every(u => /^https:\/\/dup\.example\.com\/my%20tiles\//.test(u)), 'stored under the address as the cache names it: ' + mine[0]);

  app.use('custom:quiet');
  await O.download({ name: 'Quiet', bounds: WEST, zMin: 10, zMax: 11 });
  assert.deepEqual(sorted(app.cached()), sorted(mine), 'the other spelling is the very same tiles');
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Loud').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), sorted(mine), 'and deleting one area leaves the other every one of them');
});

test('one address spelled two ways is one tile: the clean-up never takes another area\'s either', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // A keyed provider whose key has a character the cache writes differently, beside a 512 px area to be cleaned up.
  app.providers.push(provider({ id: 'apos', url: "https://NEAR.example.com:443/u/{z}/{x}/{y}.png?token={key}", key: "it's" }));
  app.use('custom:apos');
  await O.download({ name: 'Keyed', bounds: WEST, zMin: 10, zMax: 11 });
  const theirs = app.cached();
  assert.ok(theirs.length > 3 && theirs.every(u => /^https:\/\/near\.example\.com\/u\/.*token=it%27s$/.test(u)), 'as the cache names it: ' + theirs[0]);

  // the old 512 px area goes in beside it, unstamped, and the app starts again
  const strays = oldAddressesOf(providerOf('custom:big512'), WEST, 10, 11, SCREEN);
  const areas = JSON.parse(app.storage.get('gengis.offline')).concat([oldArea('big', 'custom:big512', WEST, 10, 11)]);
  app.storage.set('gengis.offline', JSON.stringify(areas));
  app.storage.delete('gengis.offline.addr');
  app.cache.seed(CACHE, strays);
  await restart(app);
  assert.deepEqual(sorted(app.cached()), sorted(theirs), 'the strays went and the keyed area kept every tile');
  assert.equal(O.areas.find(a => a.id === 'big').stale, true);
});

test('an address is named as the cache names it, however it is written', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // Every spelling that names the same entry as a plainer one. The cache is asked under the name it uses itself, so
  // a download stores it there and a delete of that very area finds it again.
  const cases = [
    ['capitals in the host', 'https://CAPS.example.com/t/{z}/{x}/{y}.png', 'https://caps.example.com/t/'],
    ['the default port', 'https://port.example.com:443/t/{z}/{x}/{y}.png', 'https://port.example.com/t/'],
    ['the default port on http', 'http://port.example.com:80/t/{z}/{x}/{y}.png', 'http://port.example.com/t/'],
    ['a space in the path', 'https://space.example.com/my tiles/{z}/{x}/{y}.png', 'https://space.example.com/my%20tiles/'],
    ['a host in another script', 'https://bücher.example.com/t/{z}/{x}/{y}.png', 'https://xn--bcher-kva.example.com/t/'],
    ['dot segments', 'https://dots.example.com/a/../t/{z}/{x}/{y}.png', 'https://dots.example.com/t/'],
    ['a backslash', 'https://back.example.com\\t/{z}/{x}/{y}.png', 'https://back.example.com/t/'],
    ['a fragment', 'https://frag.example.com/t/{z}/{x}/{y}.png#a', 'https://frag.example.com/t/'],
    // and the addresses that have no scheme of their own: the browser resolves each of these against the page, and
    // asks for a real tile, so every one of them has to be named the same way here
    ['no scheme at all', '//sp.example.com/pr/{z}/{x}/{y}.png', 'https://sp.example.com/pr/'],
    ['a path from the root', '/tiles/{z}/{x}/{y}.png', 'https://app.example.com/tiles/'],
    ['a path beside the page', 'tiles/{z}/{x}/{y}.png', 'https://app.example.com/gengis/tiles/'],
    ['the page\'s own scheme written out', 'https:host/{z}/{x}/{y}.png', 'https://app.example.com/gengis/host/']
  ];
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: EAST, zMin: 10, zMax: 10 }); // a second area, so nothing is simply wiped
  const kept = sorted(app.cached());
  let n = 0;
  for (const [what, url, starts] of cases) {
    const id = 'spell' + (++n);
    app.providers.push(provider({ id, url }));
    app.use('custom:' + id);
    // every address the cache is handed, exactly as it was handed over
    const asked = [];
    app.cache.setBetween(async (act, u) => { asked.push(u); });
    await O.download({ name: what, bounds: WEST, zMin: 10, zMax: 10 });
    const mine = app.cached().filter(u => !kept.includes(u));
    assert.ok(mine.length > 0, what + ': it stored tiles');
    assert.ok(mine.every(u => u.startsWith(starts) && !u.includes('#')), what + ': under the name the cache uses (' + mine[0] + ')');
    assert.equal(await O.remove(O.areas.find(a => a.name === what).id), 'deleted', what + ': and the delete finds them');
    app.cache.setBetween(null);
    assert.deepEqual(sorted(app.cached()), kept, what + ': every one of them');
    // The cache is asked under that name and never under the address as the provider writes it: a cache that parses
    // what it is given would answer either way, and the app's own comparisons would then be against another string.
    assert.ok(asked.length > 0, what + ': the cache was asked about it');
    assert.ok(asked.every(u => u.startsWith(starts) && !u.includes('#') && !/[A-Z]| |\\\\/.test(u)),
      what + ': each call was made with the name itself (' + asked.find(u => !u.startsWith(starts)) + ')');
  }
});

test('an address that is no address names no entry, and the cache is never asked about it', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // A space in the host: the page itself cannot be a base for it, so there is no address and no entry to find.
  app.providers.push(provider({ id: 'nothing', url: 'https://ex ample.com/t/{z}/{x}/{y}.png' }));
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: WEST, zMin: 10, zMax: 10 });
  const kept = sorted(app.cached());
  const asked = [];
  app.cache.setBetween(async (act, u) => { asked.push(act + ' ' + u); });

  app.use('custom:nothing');
  const job = await O.download({ name: 'Nowhere', bounds: WEST, zMin: 10, zMax: 10 });
  assert.equal(job.done, 0, 'nothing stored');
  assert.ok(job.failed > 0, 'every tile of it counted as failed');
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Nowhere').id), 'kept', 'and the delete says the tiles could not be found');
  app.cache.setBetween(null);
  assert.deepEqual(sorted(app.cached()), kept, 'the other area is untouched');
  assert.ok(!asked.some(a => a.includes('ex ample') || /^\w+ $/.test(a)), 'the cache was asked nothing about it: ' + asked.slice(0, 2));
});

test('one address with a fragment and one without are one entry, and a delete keeps the twin\'s tiles', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.providers.push(provider({ id: 'plainf', url: 'https://frag.example.com/f/{z}/{x}/{y}.png' }),
    provider({ id: 'hashf', url: 'https://frag.example.com/f/{z}/{x}/{y}.png#a' }));
  app.use('custom:plainf');
  await O.download({ name: 'Plain', bounds: WEST, zMin: 10, zMax: 11 });
  const mine = sorted(app.cached());
  assert.ok(mine.length > 3 && mine.every(u => !u.includes('#')), 'the cache names an entry without the fragment');
  app.use('custom:hashf');
  await O.download({ name: 'Hash', bounds: WEST, zMin: 10, zMax: 11 });
  assert.deepEqual(sorted(app.cached()), mine, 'so the one with a fragment is the very same entries');
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Hash').id), 'deleted');
  assert.deepEqual(sorted(app.cached()), mine, 'and deleting one area leaves the other every tile');
});

// (The one place such an address does stay while the area exists is the record's own copy of the address template,
// which is the address as the user typed it into the provider form - the settings hold the same text. That is the
// user's own doing and is kept, but nothing else of it goes anywhere.)
test('an address with a password in it reaches no cache call, no log and no message', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const SECRET = 'pw-secret';
  app.providers.push(provider({ id: 'creds', url: 'https://user:' + SECRET + '@creds.example.com/t/{z}/{x}/{y}.png' }));
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: WEST, zMin: 10, zMax: 11 }); // a second area, so nothing is simply wiped
  const kept = sorted(app.cached());

  // Nothing of it is ever handed to the cache: a request cannot be made from it, and the error would carry the word
  const asked = [];
  app.cache.setBetween(async (what, url) => { asked.push(what + ' ' + url); });

  // Nothing can be made of such an address: a download stores none of it and says how many failed
  app.use('custom:creds');
  const job = await O.download({ name: 'Creds', bounds: WEST, zMin: 10, zMax: 10 });
  assert.equal(job.done, 0, 'not one tile stored');
  assert.ok(job.failed > 0, 'and every one of them counted as failed');
  assert.deepEqual(sorted(app.cached()), kept, 'the cache is as it was');

  // and the delete ends with the truth, having touched nothing
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Creds').id), 'kept', 'it says the tiles could not be found');
  assert.equal(O.areas.length, 1, 'and the record is gone all the same');
  assert.deepEqual(sorted(app.cached()), kept);

  // the same through the one-off clean-up, which looks at every unstamped area
  const areas = JSON.parse(app.storage.get('gengis.offline')).concat([oldArea('old', 'custom:creds', WEST, 10, 11)]);
  app.storage.set('gengis.offline', JSON.stringify(areas));
  app.storage.delete('gengis.offline.addr');
  await restart(app);
  assert.deepEqual(sorted(app.cached()), kept, 'nothing of the cache was touched');
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'and the run finished');

  // the cache is asked about every other area's addresses all the same, and never about this one's
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Keep').id), 'deleted', 'the area beside it is deleted as usual');
  app.cache.setBetween(null);
  assert.ok(asked.some(a => a.includes('tiles.example.com')), 'the cache was asked about other addresses (' + asked.length + ')');
  // never about that one, and not with an empty address in its place either: it is left out before any call is made
  assert.ok(!asked.some(a => a.includes('creds.example.com')), 'the address itself never reached a call: ' + asked.filter(a => a.includes('creds')).slice(0, 2));
  assert.ok(!asked.some(a => /^\w+ ?$/.test(a)), 'and nothing was asked in its place: ' + asked.filter(a => /^\w+ ?$/.test(a)).slice(0, 2));
  const said = app.logs.concat(app.toasts).join(' | ');
  assert.ok(!said.includes(SECRET), 'nothing carrying the password was logged or said: ' + said);
  for (const [k, v] of app.storage) assert.ok(!String(v).includes(SECRET), 'and nothing stored it once the area is gone (' + k + ')');
});

test('an area on such a provider keeps the address the user typed, and only that', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const SECRET = 'pw-secret';
  app.providers.push(provider({ id: 'creds2', url: 'https://user:' + SECRET + '@creds.example.com/t/{z}/{x}/{y}.png' }));
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: WEST, zMin: 10, zMax: 10 }); // a second area, so nothing is simply wiped
  app.use('custom:creds2');
  await O.download({ name: 'Creds', bounds: WEST, zMin: 10, zMax: 10 });
  // The record keeps the provider's own template so that an edit to the provider cannot move the area's tiles. For
  // an address written with a user name and a password that is the address as typed, which the settings hold too:
  // the user's own doing, and the one place of this app's where it stays while the area is listed.
  const rec = O.areas.find(a => a.name === 'Creds');
  assert.equal(rec.spec.url, 'https://user:' + SECRET + '@creds.example.com/t/{z}/{x}/{y}.png', 'as the provider has it');
  assert.ok(JSON.stringify(app.providers).includes(SECRET), 'which is what the settings hold as well');
  // and nothing else: no toast, no log, and no second copy anywhere once the area is gone
  assert.equal(await O.remove(rec.id), 'kept');
  for (const [k, v] of app.storage) assert.ok(!String(v).includes(SECRET), 'nothing of it is left behind (' + k + ')');
  assert.ok(!app.logs.concat(app.toasts).join(' | ').includes(SECRET), 'and nothing was said about it');
});

test('work that fails inside a turn is not run a second time', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  let asked = 0;
  app.MB.data = { catalog() { asked++; throw new Error('the data layers failed'); } };
  await assert.rejects(() => O.download({ name: 'Gone', bounds: WEST, zMin: 10, zMax: 10, includeData: true }), /the data layers failed/);
  delete app.MB.data;
  // The browser's lock is given up when the work inside it fails, and that failure is the work's own: it is handed
  // back as it is. (A lock that cannot be had in the first place is another thing, and falls back to the chain.)
  assert.equal(asked, 1, 'it was run once, not again on its own failure');
});

test('a failure is logged with what went wrong, and never with the address it went wrong on', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
  await O.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 11 });
  // storage that fails the way a browser's does: its message carries the address it was handed, key and all
  const open = app.cache.api.open;
  app.cache.api.open = async name => {
    const c = await open(name);
    c.delete = async u => { const e = new Error('Cache delete failed for ' + u + '?key=secret-key'); e.name = 'InvalidStateError'; throw e; };
    return c;
  };
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Going').id), 'kept');
  app.cache.api.open = open;

  const line = app.logs.join(' | ');
  assert.match(line, /Offline areas: delete InvalidStateError: Cache delete failed for <address>/, 'what went wrong, in words someone can act on');
  assert.ok(!line.includes('tiles.example.com'), 'with the address taken out of it: ' + line);
  assert.ok(!line.includes('secret-key'), 'and nothing an address can carry');

  // the same for the shapes an address comes in that are not a scheme and two slashes: one with no scheme of its
  // own (which the app resolves against the page), one named by host and port, a query string on its own, a name
  // and password against a host, and a host that says www
  const shapes = [
    ['Cache delete failed for tiles.example.com/letters/10/300/384.png?key=secret-key', 'tiles.example.com'],
    ['Cache put failed for tiles.example.com:8443/letters/10/300/384.png', 'tiles.example.com'],
    ['Request failed: ?key=secret-key&style=dark', 'secret-key'],
    ['Entry /letters/10/300/384.png?token=secret-key could not be read', 'secret-key'],
    ['Refused by tiles.example.com/letters?token=secret-key', 'secret-key'],
    ['Login failed for admin:secret-key@gateway', 'secret-key'],          // credentials with no dot and no scheme
    ['Blocked by www.tiles-example.com', 'www.tiles-example.com'],         // a host that names itself www
    // and the shapes an address comes in that have no dotted host and no scheme to go by
    ['Cache delete failed for [2001:db8::1]/letters/secret-key/10/300/384.png', 'secret-key'], // written by IPv6 number
    ['Cache put failed for localhost/letters/secret-key/10/300/384.png', 'secret-key'],        // a host that needs no dot
    ['Cache put failed for localhost:8080/letters/secret-key/1.png', 'secret-key'],
    ['Cache put failed for tileserver:8080/letters/secret-key/1.png', 'secret-key'],           // a name and a port
    ['Refused by :secret-key@gateway/t', 'secret-key'],                                        // a password with no name
    ['Request failed: style=dark&key=secret-key', 'secret-key'],                               // parameters with no ? of their own
    ['Redirected to #access_token=secret-key', 'secret-key'],                                  // a key in a fragment
    ['Refused: data:text/plain;base64,secret-key', 'secret-key'],                              // an address that carries its own body
    // an address broken over lines, which the browser says as it was given: in a key's name, in its value, before it
    ['Failed to parse URL from https://t.example.com/wms?a=1&to\nken=secret-key', 'secret-key'],
    ['Failed to parse URL from https://t.example.com/wms?a=1&api_\r\n\tkey=secret-key', 'secret-key'],
    ['Request failed: ?a=1&to\nken=secret-key', 'secret-key'],
    ['Request failed: password=sec\nret-key', 'ret-key'],
    ['Request failed\nkey=secret-key', 'secret-key'],
    ['Login failed for admin:sec\nret-key@gateway', 'ret-key'],
    ['Failed to parse URL from https://t.example.com/wms?a=1&to\n    ken=secret-key', 'secret-key'],
    ['Refused https://a.example/b then\ndata:text/plain;base64,secret-key', 'secret-key'],
    ['Refused https://a.example/b by\nlocalhost/t/secret-key/1', 'secret-key']
  ];
  for (const [message, secret] of shapes) {
    const one = offlineApp(), O1 = one.MB.offline;
    one.use('custom:letters');
    await O1.download({ name: 'Keep', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
    await O1.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 11 });
    const open1 = one.cache.api.open;
    one.cache.api.open = async name => {
      const c = await open1(name);
      c.delete = async () => { const e = new Error(message); e.name = 'InvalidStateError'; throw e; };
      return c;
    };
    assert.equal(await O1.remove(O1.areas.find(a => a.name === 'Going').id), 'kept');
    one.cache.api.open = open1;
    const said = one.logs.join(' | ');
    assert.ok(said.includes('Offline areas: delete InvalidStateError'), message + ': the failure is still named: ' + said);
    assert.ok(said.includes('<address>'), message + ': and what was taken out says so: ' + said);
    assert.ok(!said.includes(secret), message + ': nothing of the address itself: ' + said);
  }

  // What is not an address stays as it was written: a scrub that eats the words leaves nobody able to act on the
  // line. A decimal, a file name, a dotted name, a question in prose - and the browsers' own messages, which are
  // the ones that matter most.
  const kept = [
    "Failed to execute 'put' on 'Cache': Quota exceeded.",
    'Failed to execute \'match\' on \'Cache\': Unexpected internal error.',
    'The operation was aborted.',
    'Failed to fetch',
    'Unable to open the database',
    'the run stopped at step 3.2 of 4',
    'offline.js could not be read',
    'MB.offline.remove gave up',
    'Is the cache open? It was not',
    'Quota exceeded by 12.5 per cent',
    'vendor/html-to-image/html-to-image.js is missing',
    'at 12:30 the ratio was 3:2',
    'mail user@example.com for help',
    'the host tiles.example.com answered nothing',
    // a path with no host is left as it is: there is no key in a path of the app's own making, and the words of one
    // are what tells a reader which tile the failure was about
    'Entry /letters/10/300/384.png could not be read',
    // where a failure was thrown: a file name with a line and a column is not a host with a port
    'thrown at offline.js:412:15',
    'thrown at app.js:1:2345',
    // words that end in one of the names a key rides under
    'monkey=3 and bypass=true and compass=north',
    // and the rest of what prose is made of
    'the ratio 3:2/5 held',
    'the clock said [12:30]',
    'What?!',
    'see ?help for more',
    'a=1&b=2 was the query',
    'the first line\nand the second'
  ];
  for (const message of kept) {
    const one = offlineApp(), O1 = one.MB.offline;
    one.use('custom:letters');
    await O1.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 10 });
    const open1 = one.cache.api.open;
    one.cache.api.open = async nameOf => {
      const c = await open1(nameOf);
      c.delete = async () => { const err = new Error(message); err.name = 'InvalidStateError'; throw err; };
      return c;
    };
    await O1.remove(O1.areas[0].id);
    one.cache.api.open = open1;
    const said = one.logs.join(' | ');
    assert.ok(said.includes(message), JSON.stringify(message) + ': comes through as it was written, not as <address>: ' + said);
  }

  // However long the message, the scrubbing reads a bounded amount of it: a run of dotted words is the shape that
  // made one of these patterns walk the text again from every word in it (half a second at 20,000 characters in
  // Node, and a third of that in a browser; a message is only ever shown 200 characters of).
  const dots = offlineApp(), OD = dots.MB.offline;
  dots.use('custom:letters');
  await OD.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 10 });
  const openD = dots.cache.api.open;
  dots.cache.api.open = async nameOf => {
    const c = await openD(nameOf);
    c.delete = async () => { throw new Error('Cache delete failed for ' + 'a.'.repeat(40000) + 'a'); };
    return c;
  };
  const t0 = Date.now();
  await OD.remove(OD.areas[0].id);
  const took = Date.now() - t0;
  // (one area only: whatever the delete made of the cache, the line it wrote is what this is about)
  dots.cache.api.open = openD;
  assert.ok(took < 500, 'the line is made without the page being held up (' + took + ' ms)');
  assert.ok(dots.logs.join(' ').includes('Offline areas: delete'), 'and the failure is still named: ' + dots.logs.join(' | '));

  // and a message far longer than the console line is cut only once the addresses are out of it, so a cut can never
  // leave half of one behind
  const long = offlineApp(), O2 = long.MB.offline;
  long.use('custom:letters');
  await O2.download({ name: 'Keep', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
  await O2.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 11 });
  const open2 = long.cache.api.open;
  long.cache.api.open = async name => {
    const c = await open2(name);
    // the address falls across the end of the console line: cut before the scrub, what is left of it no longer
    // reads as an address, and the name and password in it are simply there
    c.delete = async () => { throw new Error('Storage failed. '.repeat(12) + 'user:secret-key@tiles.example.com/letters/10/300/384.png'); };
    return c;
  };
  assert.equal(await O2.remove(O2.areas.find(a => a.name === 'Going').id), 'kept');
  long.cache.api.open = open2;
  {
    const said2 = long.logs.join(' | ');
    assert.ok(!/secret|user:/.test(said2), 'nothing of the name or the password: ' + said2);
  }

  // and the same where the message is longer than the app reads of one at all: what it is cut back to is a whole
  // word, so an address cannot be left half there either
  const far = offlineApp(), OF = far.MB.offline;
  far.use('custom:letters');
  await OF.download({ name: 'Keep', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
  await OF.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 10 });
  const openF = far.cache.api.open;
  far.cache.api.open = async nameOf => {
    const c = await openF(nameOf);
    // addresses as far as the app reads, and then a name and password across that mark: cut anywhere but at the end
    // of a word, what is left of them reads as words of its own and lands in the line (the addresses before it take
    // ten characters each once they are scrubbed, so there is room for it)
    c.delete = async () => { throw new Error('https://a.example.com/very/long/path/that/is/long/enough '.repeat(17) + 'user:secret-key-secret-key-secret@gateway/letters/1.png'); };
    return c;
  };
  assert.equal(await OF.remove(OF.areas.find(a => a.name === 'Going').id), 'kept');
  far.cache.api.open = openF;
  const cut = far.logs.join(' | ');
  assert.ok(!cut.includes('secret-key'), 'the key is not in the line: ' + cut);
  assert.ok(!/secret|user:|sec$/.test(cut), 'not even a piece of it, nor of the name beside it: ' + cut);
  assert.ok(!cut.includes('tiles.example.com'), 'nor any part of the address: ' + cut);
  assert.ok(!/https?:\/|example\.|\.com|\.png/.test(cut), 'nor a piece of one left by the cut: ' + cut);
});

test('a delete whose storage gives up part-way still says what happened', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 });
  await O.download({ name: 'Going', bounds: WEST, zMin: 10, zMax: 11 });
  const open = app.cache.api.open;
  app.cache.api.open = async name => { const c = await open(name); c.delete = async () => { throw new Error('storage gave up'); }; return c; };
  const how = await O.remove(O.areas.find(a => a.name === 'Going').id);
  app.cache.api.open = open;
  assert.equal(how, 'kept', 'it says the tiles could not be found instead of throwing out of the click');
  assert.equal(O.areas.length, 1, 'and the record is gone');
  assert.ok(app.logs.join(' ').includes('Offline areas: delete'), 'with a line in the log that names no address');
  assert.ok(!app.logs.join(' ').includes('tiles.example.com'), 'nothing of the address itself: ' + app.logs.join(' | '));
});

test('a download that stops on an error leaves nothing behind and no job running', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: WEST, zMin: 10, zMax: 11 });
  const kept = sorted(app.cached());

  // the next download has its tiles but stops on the data layers it was asked to include
  app.MB.data = { catalog() { throw new Error('the data layers failed'); } };
  await assert.rejects(() => O.download({ name: 'Gone', bounds: EAST, zMin: 10, zMax: 12, includeData: true }), /the data layers failed/);
  delete app.MB.data;
  assert.equal(O.job, null, 'no download is left running');
  assert.equal(O.areas.length, 1, 'no record was made of it');
  assert.deepEqual(sorted(app.cached()), kept, 'what it had stored is gone, and the other area is untouched');
  // and the next download works, instead of being told one is already running
  const job = await O.download({ name: 'Again', bounds: EAST, zMin: 10, zMax: 11 });
  assert.equal(job.failed, 0);
});

test('another window\'s areas are never lost or wiped by this one', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = providerOf('custom:letters');
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const a = O.areas[0];
  // the other window downloads B: this window knows nothing of it until it reads the list again
  const theirs = addressesOf(p, EAST, 10, 11, false);
  const otherWindow = JSON.parse(app.storage.get('gengis.offline')).concat([{
    id: 'B', name: 'B', bounds: EAST, zMin: 10, zMax: 11, basemap: 'custom:letters', basemapName: 'XYZ letter subdomains',
    tiles: theirs.length, failed: 0, bytes: 1, dataCells: 0, created: Date.now(), addr: 2
  }]);
  app.storage.set('gengis.offline', JSON.stringify(otherWindow));
  app.cache.seed(CACHE, theirs);

  assert.equal(await O.remove(a.id), 'deleted');
  assert.equal(app.cache.stores.has(CACHE), true, 'the other window\'s area is still listed, so the cache stays');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'with every tile of its own');
  assert.deepEqual(plain(O.areas.map(x => x.id)), ['B'], 'and its record is kept, not overwritten');
});

test('an area saved by another window while this one is deleting is not wiped with the cache', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = providerOf('custom:letters');
  const FAR = [[41.5, -73.0], [41.7, -72.8]]; // ground of its own, so the delete has nothing of theirs to take
  app.use('custom:letters');
  await O.download({ name: 'A', bounds: WEST, zMin: 10, zMax: 11 });
  const a = O.areas[0];
  const theirs = addressesOf(p, FAR, 10, 11, false);
  const otherWindow = JSON.parse(app.storage.get('gengis.offline')).concat([{
    id: 'B', name: 'B', bounds: FAR, zMin: 10, zMax: 11, basemap: 'custom:letters', basemapName: 'XYZ letter subdomains',
    tiles: theirs.length, failed: 0, bytes: 1, dataCells: 0, created: Date.now(), addr: 2
  }]);

  // the other window saves its own area while this one is already deleting
  let once = false;
  app.cache.setBetween(async what => {
    if (what !== 'delete' || once) return;
    once = true;
    app.storage.set('gengis.offline', JSON.stringify(otherWindow));
    app.cache.seed(CACHE, theirs);
  });
  assert.equal(await O.remove(a.id), 'deleted');
  app.cache.setBetween(null);
  assert.ok(once, 'the other window got in while the tiles were going');
  assert.equal(app.cache.stores.has(CACHE), true, 'the cache is not wiped: an area is listed again');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(theirs)), 'with every tile of the other window\'s area');
  assert.ok(O.areas.some(x => x.id === 'B'), 'and its record stays');
  // (the other window wrote its own copy of the list, which still had this area in it: that is its own staleness,
  // and all this one can do is not take the cache down with it)
});

test('a stored list that cannot be read deletes nothing', async () => {
  for (const [what, raw] of [['not JSON', '[{'], ['not a list', '{"a":1}'], ['a record that is not one', '[null]']]) {
    const app = offlineApp();
    const tiles = oldAddressesOf(providerOf('custom:tms'), BOX, 10, 12, SCREEN);
    await app.MB.offline.ready;
    app.storage.set('gengis.offline', raw);
    app.storage.delete('gengis.offline.addr');
    app.cache.seed(CACHE, tiles);
    await restart(app);
    assert.equal(app.cache.stores.has(CACHE), true, what + ': the cache is left alone');
    assert.deepEqual(sorted(app.cached()), sorted(tiles), what + ': with every tile in it');
    assert.equal(app.storage.get('gengis.offline.addr'), '2', what + ': and the run is over');
  }
});

test('a list that could not be read stays unread through a download and a delete', async () => {
  // Saving the list must not turn it into one this app believes it can account for: the entries in the cache that
  // the unreadable list may have named are still being served to the map.
  for (const [what, raw, left] of [['not JSON', '[{', null], ['not a list', '{"a":1}', null],
    ['a null beside a record', null, 'null']]) {
    const app = offlineApp(), O = app.MB.offline;
    const p = providerOf('custom:letters');
    const theirs = addressesOf(p, [[41.5, -73.0], [41.7, -72.8]], 10, 11, false); // tiles no readable record names, on ground of their own
    await O.ready;
    app.storage.set('gengis.offline', raw === null
      ? JSON.stringify([{ id: 'good', name: 'Good', bounds: WEST, zMin: 10, zMax: 11, basemap: 'custom:letters', basemapName: 'x', tiles: 4, failed: 0, bytes: 1, dataCells: 0, created: 1, addr: 2 }, null])
      : raw);
    app.cache.seed(CACHE, theirs);
    await restart(app);
    assert.equal(O.listUnread, true, what + ': the list is known to hold something this app cannot read');

    // a download, which saves the list, and then a delete of everything it can see
    app.use('custom:letters');
    await O.download({ name: 'Mine', bounds: WEST, zMin: 10, zMax: 10 });
    assert.equal(O.listUnread, true, what + ': and saving it does not make it readable');
    if (left) assert.match(app.storage.get('gengis.offline'), /null/, what + ': what it could not read is still in the list');
    for (const a of O.areas.slice()) assert.equal(await O.remove(a.id), 'deleted', what + ': the delete goes through');
    assert.equal(app.cache.stores.has(CACHE), true, what + ': and the cache is not wiped on the word of that list');
    assert.ok(theirs.every(u => app.cached().includes(u)), what + ': every tile nothing named is still there');
  }
});

test('what could not be read is written back once, however often the list is saved', async () => {
  const app = offlineApp(), O = app.MB.offline;
  await O.ready;
  app.storage.set('gengis.offline', JSON.stringify([null, { id: 'junk' }, oldArea('good', 'custom:letters', WEST, 10, 10)]));
  for (let i = 0; i < 5; i++) { O.read(); O.save(); } // as every turn does: read the list, change it, write it back
  const list = JSON.parse(app.storage.get('gengis.offline'));
  assert.equal(list.length, 3, 'three entries, as there were (' + JSON.stringify(list).slice(0, 120) + ')');
  assert.equal(list.filter(a => a === null).length, 1, 'the one it cannot read is there once');
  assert.equal(list.filter(a => a && a.id === 'junk').length, 1, 'and so is the other');
  assert.equal(list.filter(a => a && a.id === 'good').length, 1, 'beside the record it can read');
});

test('an odd record in the stored list is dropped, and the good ones still work', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const odd = [oldArea('good', 'custom:big512', BOX, 10, 11), null, 'x', 5, {}, { id: 'nobounds', basemap: 'custom:tms', zMin: 10, zMax: 11 },
    { id: 'strings', basemap: 'custom:big512', bounds: 'x', zMin: 'a', zMax: 'b' }, Object.assign(oldArea('num', 'custom:tms', BOX, 10, 11), { basemap: 5 })];
  const strays = oldAddressesOf(providerOf('custom:big512'), BOX, 10, 11, SCREEN);
  await oldDevice(app, odd, strays);
  await restart(app);
  assert.deepEqual(plain(O.areas.map(a => a.id)), ['good'], 'only what a record is stays');
  assert.equal(O.areas[0].stale, true, 'and it was still put right');
  assert.equal(app.cache.stores.has(CACHE), true, 'the cache is not wiped on the word of a list like that');
  assert.deepEqual(app.cached(), [], 'though the strays of the record it could read are gone');
});

test('a download that is canceled leaves no tiles behind, and takes none from an area', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  await O.download({ name: 'Keep', bounds: WEST, zMin: 10, zMax: 11 });
  const kept = sorted(app.cached());

  const release = app.hold();
  const running = O.download({ name: 'Gone', bounds: EAST, zMin: 10, zMax: 12 });
  await tick();
  O.cancel();
  release();
  const whileClearing = [];
  app.cache.setBetween(async what => { if (what === 'delete') whileClearing.push(!!(O.job && O.job.started)); });
  const job = await running;
  app.cache.setBetween(null);
  assert.ok(whileClearing.length > 0 && whileClearing.every(Boolean), 'it still counted as the running download while it cleared up');
  assert.equal(job.cancelled, true, 'the download was canceled');
  assert.equal(O.areas.length, 1, 'no record was made of it');
  assert.equal(app.cache.stores.has(CACHE), true, 'the area it overlaps keeps the cache');
  assert.deepEqual(sorted(app.cached()), kept, 'what it had fetched is gone, and the area it overlaps is untouched');
  assert.equal(O.job, null, 'and it counts as running until the last of it is cleared away');

  // the very first download of all, canceled: nothing is listed, so no cache is left standing empty
  const fresh = offlineApp();
  fresh.use('custom:letters');
  const stop = fresh.hold();
  const first = fresh.MB.offline.download({ name: 'First', bounds: WEST, zMin: 10, zMax: 12 });
  await tick();
  fresh.MB.offline.cancel();
  stop();
  await first;
  assert.equal(fresh.cache.stores.has(CACHE), false, 'and no empty cache is left for the service worker to look in');

  // nor by one canceled before its turn came at all (the dialog closed while it waited for a delete)
  const third = offlineApp(), T = third.MB.offline;
  third.use('custom:letters');
  await T.download({ name: 'Only', bounds: WEST, zMin: 10, zMax: 11 });
  const deleting = T.remove(T.areas[0].id);
  const waiting = T.download({ name: 'Never', bounds: EAST, zMin: 10, zMax: 11 });
  assert.ok(T.job && !T.job.started, 'the second download is waiting its turn');
  T.cancel();
  assert.equal(await deleting, 'deleted');
  const job2 = await waiting;
  assert.equal(job2.cancelled, true);
  assert.equal(job2.done, 0, 'it never asked for a tile');
  assert.equal(third.cache.stores.has(CACHE), false, 'and left no empty cache behind');
  assert.equal(T.job, null);

  // and where there was a cache left over from an earlier session with nothing listed: the download that never got
  // its turn is the one that finds it, because nothing else was going to look again
  const over = offlineApp(), V = over.MB.offline;
  await V.ready;
  over.cache.seed(CACHE, ['https://tiles.example.com/plain/10/301/384.png']);
  over.use('custom:letters');
  let letGo;
  V.queue(() => new Promise(r => { letGo = r; })); // something else holds the turn (a delete, the clean-up)
  await tick();
  const never = V.download({ name: 'Never either', bounds: WEST, zMin: 10, zMax: 11 });
  V.cancel();
  letGo();
  await never;
  await V.looking; // (the look for an empty cache is not what the user waits for: it finishes in its own time)
  assert.equal(over.cache.stores.has(CACHE), false, 'the cache nothing listed is gone with it');
});

test('a re-download over a narrower range leaves behind only what the new record covers', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  const p = providerOf('custom:big512');
  const mine = { name: 'Mine', bounds: [[40.6, -74.1], [40.75, -73.95]], zMin: 10, zMax: 12 };
  const other = { name: 'Other', bounds: [[40.65, -74.0], [40.8, -73.85]], zMin: 10, zMax: 12 };
  await app.MB.offline.download(mine);
  await app.MB.offline.download(other);
  const id = app.MB.offline.areas.find(a => a.name === 'Mine').id;

  // the same area again, one level shallower: level 12 is no longer part of it
  await app.MB.offline.download(Object.assign({ id }, mine, { zMax: 11 }));
  const area = app.MB.offline.areas.find(a => a.id === id);
  assert.equal(area.zMax, 11, 'the record is the narrower one');
  const theirs = addressesOf(p, other.bounds, other.zMin, other.zMax, false);
  const want = new Set(addressesOf(p, mine.bounds, mine.zMin, 11, false).concat(theirs));
  assert.deepEqual(sorted(app.cached()), sorted(want), 'the level it dropped is gone, and the other area is untouched');
  // the dropped level did have tiles of its own, and the other area's share of it stayed
  const dropped = addressesOf(p, mine.bounds, 12, 12, false);
  assert.ok(dropped.some(u => !theirs.includes(u)), 'the dropped level had tiles no other area covers');
  assert.ok(dropped.filter(u => theirs.includes(u)).every(u => app.cached().includes(u)), 'what the other area covers of it stayed');
});

/* ---------------------------------------------------------------- areas stored under the old addresses
 * What the app stored before the fix, written out here by hand and not by anything under test: the grid of the
 * map's own zoom whatever the provider's tile size, labeled with the level the provider names (one less for 512 px
 * tiles), and a row counted from the south flipped against the level that was on screen at the time instead of the
 * level being addressed. */

// flipAgainst: the level whose last row the old code flipped against - the level that was on screen, counted on
// this provider's own grid (one less where its tiles are 512 px). The row itself is this tile's own.
function oldAddressOf(p, t, flipAgainst, retina) {
  const subs = subsOf(p.subdomains);
  const label = +p.tileSize === 512 ? t.z - 1 : t.z;
  const flipped = 2 ** flipAgainst - 1 - t.y;
  return String(p.url)
    .replace(/\{key\}/g, encodeURIComponent(p.key || ''))
    .replace(/\{s\}/g, subs[(t.x + t.y) % subs.length])
    .replace(/\{q\}/g, quadkeyOf(t.x, t.y, label))
    .replace(/\{z\}/g, String(label))
    .replace(/\{x\}/g, String(t.x))
    .replace(/\{y\}/g, String(p.tms ? flipped : t.y))
    .replace(/\{-y\}/g, String(flipped))
    .replace(/\{r\}/g, retina ? '@2x' : '');
}
function oldAddressesOf(p, box, zMin, zMax, flipAgainst) {
  const out = [];
  for (let z = zMin; z <= zMax; z++) {
    const r = rangeOf(box, z);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) out.push(oldAddressOf(p, { x, y, z }, flipAgainst, false));
  }
  return out;
}
// Which of those a tile server could answer: a flipped row outside the level's own grid was a 404, and nothing was
// ever stored under it. The level an address names is one below the map's zoom where the tiles are 512 px.
function couldBeStored(p, box, z, flipAgainst) {
  const g = +p.tileSize === 512 ? z - 1 : z, r = rangeOf(box, z), out = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
    const inv = 2 ** flipAgainst - 1 - y;
    if (inv >= 0 && inv <= 2 ** g - 1) out.push(oldAddressOf(p, { x, y, z }, flipAgainst, false));
  }
  return out;
}

// An area record as the app wrote one before the fix: no stamp (addr), and nothing to say its tiles are elsewhere.
const oldArea = (id, basemap, bounds, zMin, zMax) => ({
  id, name: 'Area ' + id, bounds, zMin, zMax, basemap, basemapName: basemap,
  tiles: 12, failed: 0, bytes: 120000, dataCells: 0, created: 1700000000000
});
// This device as it was before the fix, and then the app started on it again (a reload).
async function oldDevice(app, areas, urls) {
  await app.MB.offline.ready; // the start this app has already had: an empty device, with nothing to put right
  app.storage.set('gengis.offline', JSON.stringify(areas));
  app.storage.delete('gengis.offline.addr');
  if (urls && urls.length) app.cache.seed(CACHE, urls);
}
// (and one turn more: the notice waits for the start-up splash to be gone, which it already is here)
const restart = async app => { app.MB.offline.init(); await app.MB.offline.ready; await new Promise(r => setTimeout(r)); };

const BOX = [[40.6, -74.1], [40.75, -73.95]];
const SCREEN = 11; // the zoom the map happened to be at when those areas were downloaded

test('the addresses the old arithmetic gave are the ones written out here by hand', () => {
  const app = offlineApp(), A = app.MB.tileAddress;
  for (const key of ['custom:big512', 'custom:tms', 'custom:inverty', 'custom:letters', 'custom:quad', 'custom:keyed']) {
    const spec = A.spec(key), p = providerOf(key);
    for (let z = 10; z <= 12; z++) {
      const r = A.oldRange(spec, BOX, z);
      // the grid of the map's own zoom, whatever the tile size, labeled with the level the provider names
      assert.deepEqual(plain({ x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 }), rangeOf(BOX, z), key + ': the grid at ' + z);
      assert.equal(r.z, +p.tileSize === 512 ? z - 1 : z, key + ': the level it was labeled with');
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
        // one address per row the flip could have given this level: the level that was on screen may have been any
        // of them, and every flip that lands on a row this level has was answered with a tile and stored
        const spells = /\{-y\}/.test(p.url) || (p.tms && /\{y\}/.test(p.url));
        const want = [];
        for (let m = 0; m <= r.z + 1 && spells; m++) {
          const inv = 2 ** m - 1 - y;
          if (inv >= 0 && inv <= 2 ** r.z - 1) want.push(oldAddressOf(p, { x, y, z }, m, false));
        }
        if (!want.length) want.push(oldAddressOf(p, { x, y, z }, r.z, false));
        assert.deepEqual(plain(A.oldUrlsAt(spec, x, y, r.z)), want, key + ': the addresses of ' + x + '/' + y + ' at ' + z);
      }
    }
  }
  // a blended source and a WMS one were addressed by the map library itself, and had no address of this kind
  assert.deepEqual(plain(A.oldUrlsAt(A.spec('custom:blend'), 301, 384, 10)), []);
  assert.deepEqual(plain(A.oldUrlsAt(A.spec('custom:wms111'), 301, 384, 10)), []);
  // below the first level of the world there is no old grid either
  assert.equal(A.oldRange(A.spec('custom:big512'), BOX, 0), null);
});

test('areas that are missing tiles are flagged, what they stored elsewhere goes, and nothing else is touched', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // A blended source whose second sublayer names no zoom range: the old download left that sublayer out at every
  // level, so such an area is short of half its addresses although every one it has is right.
  app.providers.push(provider({ id: 'mix', type: 'multi', url: 'https://tiles.example.com/mix/{z}/{x}/{y}.png', alphas: [1, 0.5],
    sublayers: [{ type: 'xyz', url: 'https://tiles.example.com/mix/{z}/{x}/{y}.png', subdomains: 'abc', minZoom: 0, maxZoom: 18 },
      { type: 'xyz', url: 'https://tiles.example.com/mixtop/{z}/{x}/{y}.png', subdomains: 'abc' }] }));
  const A = app.MB.tileAddress;
  const areas = [
    oldArea('big', 'custom:big512', BOX, 10, 12),   // stored under addresses the map never asks for
    oldArea('tms', 'custom:tms', BOX, 10, 12),      // right at the level that was on screen, nowhere else
    oldArea('inv', 'custom:inverty', BOX, 10, 12),  // the same, with {-y} in its address
    oldArea('whole', 'custom:tms', BOX, SCREEN, SCREEN), // a TMS area of that one level only: nothing wrong with it
    oldArea('mix', 'custom:mix', BOX, 11, 11),      // the blended source, short of its second sublayer
    oldArea('plain', 'custom:letters', BOX, 10, 12) // a base map the fix never changed
  ];
  const old512 = oldAddressesOf(providerOf('custom:big512'), BOX, 10, 12, SCREEN);
  const atScreen = key => addressesOf(providerOf(key), BOX, SCREEN, SCREEN, false);
  const plainOnes = addressesOf(providerOf('custom:letters'), BOX, 10, 12, false);
  // what a blended download stored: only the sublayer that names a zoom range
  const mixOnes = Array.from(A.urls(A.spec('custom:mix'), BOX, 11, 11)).filter(u => !u.includes('/mixtop/'));
  // tiles of base maps the fix did not change, and something that is no tile of any base map here
  const others = ['https://tiles.example.com/r/11/301/770.png', 'https://tiles.example.com/zone/11/301/770.png', 'https://example.org/elsewhere/11/301/770.png'];
  const seeded = [].concat(old512, atScreen('custom:tms'), atScreen('custom:inverty'), mixOnes, plainOnes, others);
  await oldDevice(app, areas, seeded);
  assert.ok(old512.every(u => !addressesOf(providerOf('custom:big512'), BOX, 10, 12, false).includes(u)),
    'none of the 512 px area\'s addresses is one the map asks for');

  await restart(app);

  assert.deepEqual(sorted(app.cached()), sorted(new Set([].concat(atScreen('custom:tms'), atScreen('custom:inverty'), mixOnes, plainOnes, others))),
    'what the 512 px area stored is gone; every other tile stayed');
  const byId = id => app.MB.offline.areas.find(a => a.id === id);
  assert.equal(byId('big').stale, true, 'the 512 px area asks to be downloaded again');
  assert.equal(byId('tms').stale, true, 'and so does the one that has only the level that was on screen');
  assert.equal(byId('inv').stale, true);
  assert.equal(byId('mix').stale, true, 'and the blended one that was never asked for its second sublayer');
  assert.equal(byId('whole').stale, undefined, 'an area that holds every tile it should is left alone');
  assert.equal(byId('plain').stale, undefined, 'so is one on a base map the fix never changed');
  assert.deepEqual(JSON.parse(app.storage.get('gengis.offline')).filter(a => a.stale).map(a => a.id), ['big', 'tms', 'inv', 'mix'], 'and that is written down');
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'the device is marked as done');
  assert.deepEqual(app.toasts, ['4 offline areas need downloading again (Settings, Offline areas)'], 'said once, with how many');
  // and the panel's own figure leaves out what those areas say they hold, which is what is not there any more
  assert.equal((await O.stats()).tiles, 24, 'the two areas that are whole, at 12 tiles each');
});

test('the clean-up leaves alone what another area holds, whatever base map that area is on', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // One address configured twice, at two tile sizes and in two spellings: the tiles the 512 px area stored under the
  // old arithmetic are real addresses of the 256 px one, over other ground. They belong to the area that holds them,
  // whichever of the two wrote them down.
  const url = 'https://SH.example.com:443/sh/{z}/{x}/{y}.png', plainUrl = 'https://sh.example.com/sh/{z}/{x}/{y}.png';
  app.providers.push(provider({ id: 'sh512', url, tileSize: 512 }), provider({ id: 'sh256', url: plainUrl }));
  const strays = oldAddressesOf(app.providers.find(x => x.id === 'sh512'), BOX, 11, 11, 11);
  // the ground those very addresses are, well inside the tiles so no rounding reaches a neighbor
  const far = [[latAt(770.9, 10), lngAt(602.1, 10)], [latAt(769.1, 10), lngAt(603.9, 10)]];
  app.use('custom:sh256');
  await O.download({ name: 'Theirs', bounds: far, zMin: 10, zMax: 10 });
  const theirs = sorted(app.cached());
  assert.ok(strays.length > 1 && strays.map(named).every(u => theirs.includes(u)), 'what one stored is what the other holds');

  const areas = JSON.parse(app.storage.get('gengis.offline')).concat([oldArea('big', 'custom:sh512', BOX, 11, 11)]);
  app.storage.set('gengis.offline', JSON.stringify(areas));
  app.storage.delete('gengis.offline.addr');
  await restart(app);
  assert.equal(O.areas.find(a => a.id === 'big').stale, true, 'the 512 px area is flagged');
  assert.deepEqual(sorted(app.cached()), theirs, 'and not one tile of the other area was taken');
});

/* A download deeper than the view it was started from is the common case (the dialog offers three levels below the
 * zoom on screen), and there the old flip against the screen's own last row landed on a row the deeper level really
 * has - of another place. A tile server answered those with real tiles, so they were stored, and they are the bulk
 * of what an old TMS or {-y} area left behind. */

const NORTH = [[40.6, -74.1], [40.75, -73.95]];      // 40.7 N: row 0.376 of the way down the world
const ARCTIC = [[69.9, 23.6], [70.05, 23.8]];        // 70 N: 0.224 down, so two levels deeper still land on a row
const SOUTH = [[-33.95, 151.1], [-33.8, 151.25]];    // 33.9 S: 0.600 down, where no deeper level lands on one

for (const [key, where, box] of [['custom:tms', 'one level deeper than the view', NORTH], ['custom:inverty', 'one level deeper than the view', NORTH],
  ['custom:tms', 'two levels deeper than the view', ARCTIC]]) {
  test(`a row counted from the south, ${where} (${key}): what the server answered is taken out`, async () => {
    const app = offlineApp(), O = app.MB.offline, p = providerOf(key);
    const deeper = box === ARCTIC ? 13 : 12;
    // what that download stored: this level's own tiles, right; the deeper ones flipped against the screen's level,
    // which a server answers wherever the flip lands on a row that level has
    const right = addressesOf(p, box, SCREEN, SCREEN, false);
    const strays = [];
    for (let z = SCREEN + 1; z <= deeper; z++) strays.push(...couldBeStored(p, box, z, SCREEN));
    assert.ok(strays.length >= right.length, `the deeper levels did store tiles (${strays.length} of them)`);
    assert.ok(strays.every(u => !right.includes(u)), 'none of them is an address the map asks for');
    const correctDeeper = addressesOf(p, box, SCREEN + 1, deeper, false);
    assert.ok(strays.every(u => !correctDeeper.includes(u)), 'and none is a correct address of those levels either');

    await oldDevice(app, [oldArea('old', key, box, SCREEN, deeper)], right.concat(strays));
    await restart(app);
    assert.equal(O.areas[0].stale, true, 'the area is missing the deeper levels, so it asks to be downloaded again');
    assert.deepEqual(sorted(app.cached()), sorted(new Set(right)), 'what the server answered under the old rows is gone; its own tiles stay');
  });
}

test('a row counted from the south, south of the equator: there was nothing to take out', async () => {
  const app = offlineApp(), O = app.MB.offline, p = providerOf('custom:tms');
  // every flip against the screen's level is a negative row down here: those were 404s and nothing was stored
  for (let z = SCREEN + 1; z <= SCREEN + 2; z++) assert.deepEqual(couldBeStored(p, SOUTH, z, SCREEN), [], 'nothing at level ' + z);
  const right = addressesOf(p, SOUTH, SCREEN, SCREEN, false);
  await oldDevice(app, [oldArea('old', 'custom:tms', SOUTH, SCREEN, SCREEN + 2)], right);
  await restart(app);
  assert.equal(O.areas[0].stale, true, 'it is still missing the deeper levels');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(right)), 'and its own tiles are every one that was there');
});

test('512 px tiles with rows counted from the south: the grid and the row were both wrong', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = provider({ id: 'bigtms', url: 'https://tiles.example.com/bt/{z}/{x}/{y}.png', tileSize: 512, tms: true });
  app.providers.push(p);
  // its grid at the zoom on screen is one level coarser, so the flip was against 2^(SCREEN-1) - 1
  const strays = [];
  for (let z = SCREEN; z <= SCREEN + 1; z++) strays.push(...couldBeStored(p, NORTH, z, SCREEN - 1));
  assert.ok(strays.length > 1, 'it stored tiles under those rows (' + strays.length + ')');
  const right = addressesOf(p, NORTH, SCREEN, SCREEN + 1, false);
  assert.ok(strays.every(u => !right.includes(u)), 'and not one of them is an address the map asks for');

  // and south of the equator, where such a provider's own grid makes a flip against a *deeper* level land on a row
  // the addressed level has: a download that reached above the zoom on screen stored those
  const under = couldBeStored(p, SOUTH, SCREEN, SCREEN); // the screen a level deeper: 2^SCREEN - 1 - y
  assert.ok(under.length > 1, 'it stored tiles under those rows too (' + under.length + ')');

  await oldDevice(app, [oldArea('old', 'custom:bigtms', NORTH, SCREEN, SCREEN + 1), oldArea('south', 'custom:bigtms', SOUTH, SCREEN, SCREEN)], strays.concat(under));
  await restart(app);
  assert.equal(O.areas[0].stale, true);
  assert.equal(O.areas[1].stale, true);
  assert.deepEqual(app.cached(), [], 'every one of them is gone, whichever level the flip was against');
});

test('an old area that holds everything it should still has what it stored elsewhere taken out', async () => {
  const app = offlineApp(), O = app.MB.offline, p = providerOf('custom:tms');
  // A TMS area near the pole with every address the map asks for in the cache - so it is not flagged - and the rows
  // the old flip against the level on screen stored as well. Nothing else will ever come looking for those.
  const right = addressesOf(p, ARCTIC, SCREEN, SCREEN + 1, false);
  const strays = couldBeStored(p, ARCTIC, SCREEN + 1, SCREEN);
  assert.ok(strays.length > 1 && strays.every(u => !right.includes(u)), 'it did store tiles elsewhere (' + strays.length + ')');
  await oldDevice(app, [oldArea('whole', 'custom:tms', ARCTIC, SCREEN, SCREEN + 1)], right.concat(strays));
  await restart(app);
  assert.equal(O.areas[0].stale, undefined, 'it holds every tile it should, so it is not asked to download again');
  assert.deepEqual(sorted(app.cached()), sorted(new Set(right)), 'and what it stored elsewhere is gone all the same');
  assert.deepEqual(app.toasts, [], 'nothing is said about an area that is whole');
});

test('a quadkey address that spells the row out had it flipped too', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // The old code gave {-y} to every kind, quadkey included, so such a template stored a flipped row as well - and
  // the map asks for no such address at all (its own class never gives one), so the area can only be put right by
  // downloading it again.
  const p = provider({ id: 'qrow', url: 'https://q.example.com/{q}/{-y}.jpeg', subdomains: 'abc' });
  app.providers.push(p);
  assert.equal(app.MB.tileAddress.spec('custom:qrow').kind, 'quadkey');
  const strays = [].concat(couldBeStored(p, BOX, 10, 10), couldBeStored(p, BOX, 10, 11),
    couldBeStored(p, BOX, 11, 10), couldBeStored(p, BOX, 11, 11));
  assert.ok(strays.length > 3 && strays.every(u => /\/\d+\.jpeg$/.test(u)), 'the row is spelled out in each (' + strays.length + ')');
  await oldDevice(app, [oldArea('q', 'custom:qrow', BOX, 10, 11)], strays);
  await restart(app);
  assert.deepEqual(app.cached(), [], 'every one of them is gone');
});

test('a device with nothing to put right is told nothing', async () => {
  const app = offlineApp();
  const area = oldArea('plain', 'custom:letters', BOX, 10, 12);
  await oldDevice(app, [area], addressesOf(providerOf('custom:letters'), BOX, 10, 12, false));
  await restart(app);
  assert.deepEqual(app.toasts, [], 'no notice');
  assert.equal(app.MB.offline.areas[0].stale, undefined);
  assert.equal(app.cached().length, addressesOf(providerOf('custom:letters'), BOX, 10, 12, false).length, 'and its tiles are where the map looks');
});

test('the clean-up never lists the cache, however many tiles are in it', async () => {
  const app = offlineApp();
  const area = oldArea('big', 'custom:big512', BOX, 10, 11);
  const strays = oldAddressesOf(providerOf('custom:big512'), BOX, 10, 11, SCREEN);
  await oldDevice(app, [area], strays);
  // Cache Storage refuses to list a cache this size (Chromium gives up somewhere between 15,000 and 20,000
  // entries), which is where a single download of 60,000 tiles leaves a device: the clean-up has to work without it.
  app.cache.limit.keys = 1;
  await restart(app);
  assert.equal(app.cache.counts.keys, 0, 'it asked for no list of the cache at all');
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'it finished and said so');
  assert.deepEqual(app.toasts, ['An offline area needs downloading again (Settings, Offline areas)']);
  assert.deepEqual(app.cached(), [], 'and the tiles that area stored elsewhere are gone');

  app.cache.seed(CACHE, ['https://tiles.example.com/hd/9/150/192.png']); // a tile that appears after the run
  await restart(app);
  assert.equal(app.cache.counts.keys, 0, 'a later start reads no cache key either');
  assert.deepEqual(app.cached(), ['https://tiles.example.com/hd/9/150/192.png'], 'and deletes nothing');
  assert.equal(app.MB.offline.areas[0].stale, true, 'the flag stays until the area is downloaded again');
  assert.deepEqual(app.toasts.length, 1, 'and the notice is not said twice');
});

test('a clean-up cut short happens again from the start, and the run that finishes says so', async () => {
  const app = offlineApp();
  const strays = oldAddressesOf(providerOf('custom:big512'), BOX, 10, 12, SCREEN);
  await oldDevice(app, [oldArea('big', 'custom:big512', BOX, 10, 12)], strays);
  assert.ok(strays.length > 4, 'there are several tiles to go through');

  // the second delete fails (storage gives up, the page is closed): nothing is marked as done
  const open = app.cache.api.open;
  app.cache.api.open = async name => {
    const c = await open(name), del = c.delete;
    let n = 0;
    c.delete = async u => { if (++n > 1) throw new Error('interrupted'); return del(u); };
    return c;
  };
  await restart(app);
  assert.equal(app.storage.get('gengis.offline.addr'), undefined, 'the device is not marked as done');
  assert.equal(app.cached().filter(u => strays.includes(u)).length, strays.length - 1, 'one tile got through');
  assert.equal(app.MB.offline.areas[0].stale, true, 'the flag was saved all the same');
  assert.deepEqual(app.toasts, [], 'and nothing was said, because it is not over');

  app.cache.api.open = open;
  await restart(app);
  assert.deepEqual(app.cached(), [], 'the run that follows finishes the job');
  assert.equal(app.storage.get('gengis.offline.addr'), '2');
  assert.deepEqual(app.toasts, ['An offline area needs downloading again (Settings, Offline areas)'],
    'and says what is flagged, though this run flagged none of it');
});

test('with no area listed at all, the offline cache itself goes', async () => {
  const app = offlineApp();
  await oldDevice(app, [], oldAddressesOf(providerOf('custom:tms'), BOX, 10, 12, SCREEN));
  assert.equal(app.cache.stores.has(CACHE), true, 'tiles no record points to');
  await restart(app);
  assert.equal(app.cache.stores.has(CACHE), false, 'nothing is listed, so nothing is kept');
  assert.deepEqual(plain(await app.MB.offline.stats()), { tiles: 0, bytes: null }, 'and the panel\'s own count says none');
  assert.equal(app.cache.stores.has(CACHE), false, 'counting them did not make a cache of its own');

  // and a device that never downloaded anything is not given a cache to look at
  const fresh = offlineApp();
  await fresh.MB.offline.ready;
  assert.equal(fresh.cache.stores.has(CACHE), false);
  assert.equal(fresh.storage.get('gengis.offline.addr'), '2');

  // not even with an area listed: the service worker asks whether that cache is there on every tile the map draws
  const listed = offlineApp();
  await oldDevice(listed, [oldArea('big', 'custom:big512', BOX, 10, 12)], []);
  await restart(listed);
  assert.equal(listed.cache.stores.has(CACHE), false, 'nothing was downloaded here, so there is no cache to make');
  assert.equal(listed.MB.offline.areas[0].stale, true, 'and the area is flagged all the same');
});

test('an area downloaded since the fix, and one on a base map the fix never changed, are not even looked at', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:big512');
  await O.download({ name: 'Stamped', bounds: BOX, zMin: 10, zMax: 12 }); // carries the stamp and its addressing
  const stored = sorted(app.cached());
  const areas = JSON.parse(app.storage.get('gengis.offline')).concat([oldArea('plain', 'custom:letters', BOX, 10, 12)]);
  const plainOnes = addressesOf(providerOf('custom:letters'), BOX, 10, 12, false);
  app.storage.set('gengis.offline', JSON.stringify(areas));
  app.storage.delete('gengis.offline.addr');
  app.cache.seed(CACHE, plainOnes);

  const looked = [];
  app.cache.setBetween(async (what, url) => { if (what === 'match' || what === 'delete') looked.push(what + ' ' + url); });
  await restart(app);
  app.cache.setBetween(null);
  assert.deepEqual(looked, [], 'neither of them was asked about: ' + looked.slice(0, 3).join(', '));
  assert.deepEqual(sorted(app.cached()), sorted(new Set(stored.concat(plainOnes))), 'and nothing was touched');
  assert.deepEqual(plain(O.areas.map(a => !!a.stale)), [false, false], 'neither is flagged');
  assert.equal(app.storage.get('gengis.offline.addr'), '2');
});

test('an area another window saves while a download runs is still listed afterwards', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const p = providerOf('custom:letters');
  const FAR = [[41.5, -73.0], [41.7, -72.8]];
  const theirs = addressesOf(p, FAR, 10, 11, false);
  app.use('custom:letters');
  // the other window finishes its own download while this one is storing its tiles
  let once = false;
  app.cache.setBetween(async what => {
    if (what !== 'put' || once) return;
    once = true;
    app.storage.set('gengis.offline', JSON.stringify([{ id: 'B', name: 'B', bounds: FAR, zMin: 10, zMax: 11, basemap: 'custom:letters', basemapName: 'x', tiles: theirs.length, failed: 0, bytes: 1, dataCells: 0, created: 2, addr: 2 }]));
    app.cache.seed(CACHE, theirs);
  });
  await O.download({ name: 'Mine', bounds: WEST, zMin: 10, zMax: 11 });
  app.cache.setBetween(null);
  assert.ok(once, 'the other window got in while the tiles were going');
  assert.ok(O.areas.some(a => a.id === 'B') && O.areas.some(a => a.name === 'Mine'), 'both areas are listed');
  assert.ok(theirs.every(u => app.cached().includes(u)), 'and the other window\'s tiles are all there');
});

test('the notice waits for the start-up splash to go', async () => {
  const app = offlineApp(), O = app.MB.offline;
  await oldDevice(app, [oldArea('big', 'custom:big512', BOX, 10, 11)], oldAddressesOf(providerOf('custom:big512'), BOX, 10, 11, SCREEN));
  app.dom.splash = { id: 'splash' }; // the app is still starting up: a toast would be behind it
  await restart(app);
  assert.equal(O.areas[0].stale, true, 'the area was put right');
  assert.deepEqual(app.toasts, [], 'and nothing was said from behind the splash');
  app.dom.splash = null;
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(app.toasts, ['An offline area needs downloading again (Settings, Offline areas)'], 'it is said once the splash has gone');
});

test('the notice failing is named like any other failure, not left to the browser to report', async () => {
  // The notice waits for the splash, so it is said after the clean-up itself is over: nothing of the app is left to
  // catch it, and an unhandled rejection is reported by the browser whole - the message, the stack and whatever
  // address either of them carries.
  const app = offlineApp();
  await oldDevice(app, [oldArea('big', 'custom:big512', BOX, 10, 11)], oldAddressesOf(providerOf('custom:big512'), BOX, 10, 11, SCREEN));
  app.MB.toast = () => { throw new Error('Toast failed for tiles.example.com/letters/10/300/384.png?key=secret-key'); };
  await restart(app);
  await new Promise(r => setTimeout(r));

  const said = app.logs.join(' | ');
  assert.ok(said.includes('Offline areas: clean-up'), 'the failure is named, in the clean-up\'s own words: ' + said);
  assert.ok(!said.includes('tiles.example.com'), 'with the address out of it: ' + said);
  assert.ok(!said.includes('secret-key'), 'and nothing an address can carry: ' + said);
  assert.equal(app.storage.get('gengis.offline.addr'), '2', 'and the clean-up itself still counted as done');
});

test('a large area is gone through in slices, so the page is never held up', async () => {
  const app = offlineApp();
  // an area of more than a slice's worth of tiles, stored under the old addresses
  const wide = [[40.4, -74.4], [40.9, -73.6]];
  const strays = oldAddressesOf(providerOf('custom:big512'), wide, 12, 13, 12);
  assert.ok(strays.length > 300, 'more than one slice: ' + strays.length + ' tiles');
  await oldDevice(app, [oldArea('big', 'custom:big512', wide, 12, 13)], strays);
  app.timers.length = 0;
  await restart(app);
  assert.ok(app.timers.length >= 1, 'it handed the page back while it worked (' + app.timers.length + ' times)');
  assert.deepEqual(app.cached(), [], 'and finished the job');
});

test('an area downloaded since the fix loses nothing to the clean-up', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  await app.MB.offline.download({ name: 'Mine', bounds: BOX, zMin: 10, zMax: 12 });
  const stored = sorted(app.cached());
  assert.ok(stored.length > 4);
  assert.equal(app.MB.offline.areas[0].addr, 2, 'the record says which addressing it was stored under');

  app.storage.delete('gengis.offline.addr'); // the clean-up asked to run again
  await restart(app);
  assert.deepEqual(sorted(app.cached()), stored, 'every tile it downloaded is still there');
  assert.equal(app.MB.offline.areas[0].stale, undefined, 'and it is not asked to download again');
});

test('downloading a flagged area again clears the flag and leaves no tile behind', async () => {
  const app = offlineApp();
  const area = oldArea('big', 'custom:big512', BOX, 10, 12);
  await oldDevice(app, [area], oldAddressesOf(providerOf('custom:big512'), BOX, 10, 12, SCREEN));
  await restart(app);
  assert.equal(app.MB.offline.areas[0].stale, true);
  assert.deepEqual(app.cached(), [], 'its tiles were nowhere the map looks, so they are all gone');

  app.use('custom:big512');
  await app.MB.offline.download({ id: 'big', name: area.name, bounds: area.bounds, zMin: area.zMin, zMax: area.zMax });
  const now = app.MB.offline.areas.find(a => a.id === 'big');
  assert.equal(now.stale, undefined, 'the record that replaces it is not flagged');
  assert.equal(now.addr, 2);
  assert.equal(app.MB.offline.areas.length, 1, 'and it is still one area');
  assert.deepEqual(sorted(app.cached()), sorted(addressesOf(providerOf('custom:big512'), BOX, 10, 12, false)),
    'the cache holds exactly what the map asks for, and nothing else');
});

test('a provider\'s key is never written to a record or to the device\'s own marker', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // A key that is a digit, and a blended source with one: the record keeps the template as the user wrote it, so
  // what it says does not depend on what the key happens to be.
  app.providers.push(provider({ id: 'digit', url: 'https://tiles{key}.example.com/v{key}/{z}/{x}/{y}.png?k={key}', key: '1' }),
    provider({ id: 'mixkey', type: 'multi', url: 'https://tiles.example.com/mk/{z}/{x}/{y}.png?k={key}', key: 'a b&c', alphas: [1],
      sublayers: [{ type: 'xyz', url: 'https://tiles.example.com/mk/{z}/{x}/{y}.png?k={key}', subdomains: 'abc', minZoom: 0, maxZoom: 18 }] }));
  app.use('custom:keyed');
  await O.download({ name: 'Keyed', bounds: BOX, zMin: 10, zMax: 11 });
  assert.ok(app.cached().every(u => u.includes('token=a%20b%26c')), 'the key is in the addresses themselves');
  assert.equal(O.areas[0].spec.url, 'https://tiles.example.com/keyed/{z}/{x}/{y}.png?token={key}', 'the record keeps the placeholder');
  app.use('custom:digit');
  await O.download({ name: 'Digit', bounds: BOX, zMin: 10, zMax: 10 });
  assert.equal(O.areas[1].spec.url, 'https://tiles{key}.example.com/v{key}/{z}/{x}/{y}.png?k={key}', 'every placeholder of it, whatever the key is');
  app.use('custom:mixkey');
  await O.download({ name: 'Blended', bounds: BOX, zMin: 10, zMax: 10 });
  assert.equal(O.areas[2].spec.sublayers[0].url, 'https://tiles.example.com/mk/{z}/{x}/{y}.png?k={key}', 'a sublayer\'s too');
  for (const [k, v] of app.storage) {
    assert.ok(!/a%20b%26c/.test(v) && !/a b&c/.test(v), 'no key in ' + k);
  }
  // and the key as the settings have it now is what finds those tiles again (a second area stays, so the cache is
  // not simply wiped as the last area goes)
  const keyed = addressesOf(providerOf('custom:keyed'), BOX, 10, 11, false);
  assert.equal(await O.remove(O.areas[0].id), 'deleted');
  assert.ok(keyed.every(u => !app.cached().includes(u)), 'the keyed area\'s own tiles are the ones deleted');
  assert.ok(app.cached().length > 0, 'and the others are still there');
});

test('a built-in base map\'s own addressing is kept with the area too, and never its key', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.MB.settings.keys = { carto: 'k-123', cartoLabels: 'all' };
  app.use('cartoLight');
  await O.download({ name: 'Light', bounds: BOX, zMin: 10, zMax: 11 });
  assert.ok(app.cached().length > 3 && app.cached().every(u => u.includes('/light_all/') && u.includes('key=k-123')),
    'the key and the label choice are both in the addresses');
  const rec = O.areas[0];
  assert.match(rec.spec.url, /\/light_all\/.*key=\{key\}/, 'the record keeps the placeholder, not the key');
  assert.equal(rec.spec.keyGroup, 'carto', 'and which group to ask for that key again');
  for (const [k, v] of app.storage) assert.ok(!/k-123/.test(v), 'no key in ' + k);

  // the label choice is changed afterwards: the area is still deleted by the addresses it was stored under
  app.MB.settings.keys.cartoLabels = 'nolabels';
  app.use('custom:letters');
  await O.download({ name: 'Other', bounds: EAST, zMin: 10, zMax: 10 }); // a second area, so nothing is simply wiped
  assert.equal(await O.remove(rec.id), 'deleted');
  assert.ok(app.cached().every(u => !u.includes('/light_all/')), 'its own tiles are gone');

  // but a key changed since cannot find them: the app says that instead of claiming they are gone
  app.use('cartoLight');
  await O.download({ name: 'Again', bounds: BOX, zMin: 10, zMax: 11 });
  const left = sorted(app.cached());
  app.MB.settings.keys.carto = 'k-999';
  assert.equal(await O.remove(O.areas.find(a => a.name === 'Again').id), 'kept', 'the tiles are under the key it was downloaded with');
  assert.deepEqual(sorted(app.cached()), left, 'and they are still there');
});

test('naming the addresses of a large area is done in slices too', async () => {
  const app = offlineApp(), O = app.MB.offline;
  // One small area to delete, beside one of thousands of tiles: naming what that one holds is the work here, and
  // the delete itself is too small to hand the page back on its own account.
  app.use('custom:letters');
  await O.download({ name: 'Big', bounds: [[40.0, -75.0], [41.3, -73.3]], zMin: 10, zMax: 13 });
  assert.ok(O.areas[0].tiles > 2000, 'the area that stays has thousands of tiles (' + O.areas[0].tiles + ')');
  await O.download({ name: 'Small', bounds: [[41.5, -73.0], [41.55, -72.95]], zMin: 10, zMax: 10 });
  const small = O.areas.find(a => a.name === 'Small');
  assert.ok(small.tiles < 300, 'and the one to delete has a handful (' + small.tiles + ')');

  app.timers.length = 0;
  assert.equal(await O.remove(small.id), 'deleted');
  assert.ok(app.timers.length >= 1, 'it handed the page back while it named them (' + app.timers.length + ' times)');
});

test('the area that needs downloading again says so where its tile count would be', () => {
  const src = read('js/offline.js');
  assert.match(src, /STALE_NOTE = '<span class="warn">Download again: [^<]+<\/span>'/, 'a fixed warning, in the warning color');
  // and a download that is waiting its turn says so where its progress would be
  assert.match(src, /if \(job && !job\.started\) \$\('#oaStatus'\)\.textContent = 'Waiting for [^']+'/, 'the dialog says it is waiting');
  assert.match(src, /\$\{a\.stale \? STALE_NOTE : `\$\{a\.tiles\.toLocaleString\(\)\} tiles/, 'in place of the tile count and the size');
  assert.match(src, /addr: ADDR\b/, 'a new record carries the stamp');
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
  const ratio = mb('custom:big512') / mb('custom:letters');
  assert.ok(ratio > 0.9 && ratio < 1.1, 'both say about the same megabytes (' + ratio.toFixed(2) + ' times)');
});

/* ---------------------------------------------------------------- the preload */

test('the preload fetches the next level\'s addresses inside the middle of the view, and nothing else', async () => {
  const app = offlineApp();
  app.use('custom:big512');
  await app.MB.tilePrefetch.run();
  // the middle half of the view, one level in: for a 512 px provider at zoom 12 that is level 12
  const padded = app.kit.latLngBounds(app.view.bounds).pad(-0.25);
  const box = app.MB.tileAddress.box(padded);
  const want = addressesOf(providerOf('custom:big512'), box, 13, 13, false);
  assert.ok(want.length > 3 && want.length <= 24, 'a handful of tiles, under the preload\'s own limit');
  assert.ok(want.every(u => /\/hd\/12\//.test(u)), 'all of them on level 12');
  assert.deepEqual(sorted(app.fetched), sorted(want), 'exactly those were fetched');

  // tilted, the box around the view is much larger and its middle is far up the screen: a zoom still lands here
  app.fetched.length = 0;
  app.MB.tilePrefetch.lastKey = '';
  const flat = app.MB.map.viewBounds;
  app.MB.map.viewBounds = () => app.kit.latLngBounds([[40.5, -74.4], [41.4, -73.6]]);
  await app.MB.tilePrefetch.run();
  assert.deepEqual(sorted(app.fetched), sorted(want), 'the same tiles');
  app.MB.map.viewBounds = flat;

  // a second round of the same view asks for nothing again, and a volunteer-run server is never preloaded
  app.fetched.length = 0;
  await app.MB.tilePrefetch.run();
  assert.deepEqual(app.fetched, []);
  app.use('osm');
  app.MB.tilePrefetch.lastKey = '';
  await app.MB.tilePrefetch.run();
  assert.deepEqual(app.fetched, [], 'nothing is preloaded from a community tile server');

  // switched off in Settings, nothing is preloaded at all
  const again = async key => { app.use(key); app.MB.tilePrefetch.lastKey = ''; app.fetched.length = 0; await app.MB.tilePrefetch.run(); };
  app.MB.settings.prefetchTiles = 'off';
  await again('custom:big512');
  assert.deepEqual(app.fetched, [], 'nothing while the preload is switched off');
  app.MB.settings.prefetchTiles = 'on';

  // and never past the deepest level the provider has
  app.view.zoom = 14;
  await again('custom:bounded'); // its own deepest level is 14
  assert.deepEqual(app.fetched, [], 'nothing past the deepest level the provider has');

  // a round is a handful of tiles, however wide the view is
  app.view.bounds = [[20, -120], [50, -70]];
  app.view.zoom = 12;
  await again('custom:letters');
  assert.equal(app.fetched.length, 24, 'a round of a continent-wide view is still one round');
});

test('an area holds every data cell over it, up to what a download may ask for, and knows which layers are cut', async () => {
  const app = offlineApp(), O = app.MB.offline;
  app.use('custom:letters');
  const loaded = [];
  const set = (id, size, enabled) => ({ enabled, def: { id, name: id, size } });
  const sets = [set('fine', 0.05, true), set('coarse', 0.1, true), set('off', 0.05, false)];
  app.MB.data = {
    catalog: () => sets, minZoomOf: () => 8, levelFor: def => ({ idx: 0, whole: false, cellSize: def.size }),
    cellsFor(b, size, max) { // as js/datalayers.js: 24 unless told otherwise, and it stops just past the limit
      const out = [], from = v => Math.floor(v / size + 1e-6) * size;
      for (let lat = from(b.getSouth()); lat < b.getNorth() - 1e-9; lat += size) for (let lng = from(b.getWest()); lng < b.getEast() - 1e-9; lng += size) if (out.length < (max || 24) + 2) out.push({ key: lat.toFixed(2) + '_' + lng.toFixed(2), bounds: { getCenter: () => ({ lat: lat + size / 2, lng: lng + size / 2 }) } });
      return out;
    },
    loadCell: async (ds, cell) => { loaded.push(ds.def.id + ' ' + cell.key); }
  };
  const area = async bounds => { loaded.length = 0; await O.download({ name: 'A', bounds, zMin: 10, zMax: 10, includeData: true }); return id => new Set(loaded.filter(k => k.startsWith(id + ' '))).size; };
  const cut = bounds => plain(O.dataParts(app.kit.latLngBounds(bounds), 10, 10).filter(p => p.cut).map(p => p.ds.def.id));

  const small = [[40, -74.4], [40.3, -74]]; // 6 by 8 of the fine cells
  let n = await area(small);
  assert.deepEqual([n('fine'), n('coarse'), n('off')], [48, 12, 0], 'every cell of both layers that are on');
  assert.deepEqual(cut(small), []);

  const large = [[40, -75], [41, -74]]; // 20 by 20 of the fine cells, 10 by 10 of the others
  n = await area(large);
  assert.deepEqual([n('fine'), n('coarse')], [200, 100]);
  assert.deepEqual(cut(large), ['fine'], 'the layer stored in part is the one the dialog names');
  assert.equal(O.areas[O.areas.length - 1].dataCells, 300, 'and the record counts what is held');

  // what is kept of that layer is the ground around the middle of the view, wherever in the area that is
  const box = app.kit.latLngBounds(large);
  const away = (c, m) => { const p = c.bounds.getCenter(); return Math.hypot(p.lat - m.lat, (p.lng - m.lng) * Math.cos(m.lat * Math.PI / 180)); };
  for (const middle of [{ lat: 40.3, lng: -74.5 }, { lat: 40.05, lng: -74.95 }]) {
    const all = app.MB.data.cellsFor(box, 0.05, Infinity).map(c => away(c, middle)).sort((a, b) => a - b);
    const kept = O.dataParts(box, 10, 10, middle).find(p => p.ds.def.id === 'fine').cells;
    assert.equal(new Set(kept.map(c => c.key)).size, 200);
    assert.ok(Math.max(...kept.map(c => away(c, middle))) <= all[199] + 1e-6, 'no cell left out is nearer than one kept');
  }
  // an area far too large is looked at around the middle only
  let made = 0;
  const cellsFor = app.MB.data.cellsFor;
  app.MB.data.cellsFor = (b, size, max) => { const cells = cellsFor(b, size, max); made += cells.length; return cells; };
  assert.equal(O.dataParts(app.kit.latLngBounds([[-60, -170], [70, 170]]), 10, 10, { lat: 40, lng: -100 })[0].cells.length, 200);
  assert.ok(made < 5000, made + ' cells of more than ten million looked at');

  // a view over the 180th meridian: its middle is told as -179 and its bounds reach to 192, or the other way round
  for (const [bounds, lng, near] of [[[[30, 170], [50, 192]], -179, 181], [[[30, -192], [50, -170]], 179, -181]]) {
    made = 0;
    const cells = O.dataParts(app.kit.latLngBounds(bounds), 10, 10, { lat: 40, lng }).find(p => p.ds.def.id === 'fine').cells;
    assert.equal(cells.length, 200);
    cells.forEach(c => assert.ok(away(c, { lat: 40, lng: near }) < 1, 'beside the middle, not at the far edge'));
    assert.ok(made < 5000, made + ' cells looked at');
  }
});

/* ---------------------------------------------------------------- the tiles of the first visit */

test('the tiles on screen are asked for once more for the worker to keep, of a built-in map with no key only', async () => {
  const app = offlineApp(), nav = app.page.navigator, doc = app.page.document;
  const at = { bearing: 0, pitch: 0, loaded: true };
  const base = { tileZoom: () => Math.round(app.view.zoom) };
  Object.assign(app.MB.map, {
    baseMap: () => { base.spec = app.MB.tileAddress.spec(app.MB.state.basemap); return base; },
    whenDrawn: async () => {}, baseMapLoaded: () => at.loaded, getBearing: () => at.bearing, getPitch: () => at.pitch
  });
  const asked = async () => { app.pictures.length = 0; await app.MB.keepFirstTiles(); return app.pictures.map(p => p.src); };

  const want = addressesOf({ url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}' }, app.view.bounds, 12, 12, false);
  assert.ok(want.length > 3);
  assert.deepEqual(sorted(await asked()), sorted(want), 'the tiles of the view, each once');
  assert.ok(app.pictures.every(p => p.crossOrigin === 'anonymous'), 'as the map asked for them');
  assert.deepEqual(app.fetched, [], 'and nothing by fetch(), which the worker would not keep');

  app.MB.settings.keys.carto = 'secret';
  const own = app.providers.map(p => 'custom:' + p.id);
  assert.ok(own.length > 5);
  for (const key of own.concat(['osm', 'hot', 'topo', 'cyclosm', 'cartoLight', 'cartoDark', 'cartoVoyager', 'constructor', 'none'])) {
    app.use(key);
    assert.deepEqual(await asked(), [], key);
  }
  app.use('esriSat');
  const none = async what => assert.deepEqual(await asked(), [], what);
  nav.onLine = false; await none('offline'); nav.onLine = true;
  nav.connection = { saveData: true }; await none('data saver'); nav.connection = { saveData: false };
  doc.hidden = true; await none('a page nobody sees'); doc.hidden = false;
  at.bearing = 30; await none('turned'); at.bearing = 0;
  at.pitch = 40; await none('tilted'); at.pitch = 0;
  at.loaded = false; await none('a map whose own tiles never came'); at.loaded = true;
  assert.equal((await asked()).length, want.length, 'and with none of that, the view');
  assert.deepEqual(app.logs, []);
});

test('an area of a source whose address was wrapped over lines keeps its tiles, whichever way the address is written', async () => {
  const app = offlineApp(), O = app.MB.offline;
  const url = { broken: 'https://t.exam\nple.com/w/{z}/\r\n\t{x}/{y}.png?to\nken=T', whole: 'https://t.example.com/w/{z}/{x}/{y}.png?token=T' };
  const xyz = { id: 'broken', name: 'B', type: 'xyz', url: url.broken };
  const wms = { id: 'wms-broken', name: 'W', type: 'wms', layers: 'a', url: 'https://t.example.com/wms?map=a&\nSERVICE=WMS' };
  app.providers.push(xyz, wms);
  const area = { bounds: [[41.5, -73.0], [41.7, -72.8]], zMin: 10, zMax: 10 };
  for (const p of [xyz, wms]) {
    app.use('custom:' + p.id);
    await O.download(Object.assign({ name: p.id }, area));
    const kept = app.cached().sort();
    assert.ok(kept.length, 'there are tiles');
    const of = () => Array.from(O.areaUrls(O.areas[0])).map(u => new URL(u).href).sort();
    assert.deepEqual(of(), kept, 'the area names the tiles it stored');
    // the same source with its address made whole, by its file imported again
    p.url = p === xyz ? url.whole : p.url.replace('\n', '');
    assert.deepEqual(of(), kept);
    assert.deepEqual(Array.from(app.MB.tileAddress.urls(app.MB.tileAddress.spec('custom:' + p.id), area.bounds, 10, 10)).map(u => new URL(u).href).sort(), kept, 'and the map asks for those');
    await O.remove(O.areas[0].id);
    assert.deepEqual(app.cached(), [], 'and a delete finds them all');
  }
});
