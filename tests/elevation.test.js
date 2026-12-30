'use strict';
// Elevation of a point from terrain tiles (js/elevation.js): the decode, the tile arithmetic, the interpolation, and
// the asking - off until it is switched on, one request per tile of ground, none while the pointer sweeps, no value
// where there is no data, and never a value that belongs to another point.
//
// The module runs in a sandbox with no network at all, reading through the real store (js/elevstore.js), which has no
// database here unless a test brings one: the seams (_fetch of the store, _decodeImage, _now of both) are replaced,
// and time is a clock this file winds on. Tile numbers and addresses are worked out here from the slippy-map
// arithmetic every tile server states, so the module is measured against something and not against itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const fakeIndexedDB = require('./support/fakeidb');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ---------------------------------------------------------------- the arithmetic, by hand */

const RAD = Math.PI / 180;
const tileOf = (lat, lng, z) => ({
  z,
  x: Math.floor((((lng % 360) + 540) % 360) / 360 * 2 ** z),
  y: Math.floor((1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2 * 2 ** z)
});
const lngAt = (x, z) => x / 2 ** z * 360 - 180;
const latAt = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD;
const centerOf = t => ({ lat: latAt(t.y + 0.5, t.z), lng: lngAt(t.x + 0.5, t.z) });
const mt = (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;
const aws = (z, x, y) => `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${x}/${y}.png`;

const WHITNEY = { lat: 36.578581, lng: -118.291995 };

/* ---------------------------------------------------------------- the module in a sandbox */

// An RGBA tile whose pixels decode (Terrarium) to the meters the function gives. Whole meters are exact.
function image(size, metersAt, opts) {
  const o = opts || {};
  const data = new Uint8ClampedArray(size * (o.height || size) * 4);
  for (let y = 0; y < (o.height || size); y++) {
    for (let x = 0; x < size; x++) {
      const v = Math.round((metersAt(x, y) + 32768) * 256);
      const i = (y * size + x) * 4;
      data[i] = (v >> 16) & 255; data[i + 1] = (v >> 8) & 255; data[i + 2] = v & 255;
      data[i + 3] = o.alpha == null ? 255 : o.alpha;
    }
  }
  return { width: size, height: o.height || size, data };
}
const flat = (size, m) => image(size, () => m);
// The same image as the bytes a service sends (its size, then its pixels), and back: what the module is handed is
// bytes, which the store copies, so a test's image travels as some.
function pack(img) {
  const out = new Uint8Array(8 + img.data.length);
  new Uint32Array(out.buffer, 0, 2).set([img.width, img.height]);
  out.set(img.data, 8);
  return out.buffer;
}
function unpack(buf) {
  const [width, height] = new Uint32Array(buf, 0, 2);
  return { width, height, data: new Uint8ClampedArray(buf, 8) };
}
const plain = v => JSON.parse(JSON.stringify(v)); // (the sandbox's objects, as this realm's)

const nope = reason => ({ state: 'none', reason }); // no value, and why (what the readout's tooltip is made of)
const abortError = () => { const e = new Error('Aborted'); e.name = 'AbortError'; return e; };
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)); };

// A clock that drives both the module's timers and its _now.
function fakeClock() {
  let at = 1700000000000, seq = 0;
  const timers = new Map();
  return {
    now: () => at,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: at + (ms || 0) }); return id; },
    clearTimeout: id => { timers.delete(id); },
    pending: () => timers.size,
    async tick(ms) {
      const end = at + ms;
      for (;;) {
        let next = null;
        timers.forEach((t, id) => { if (t.at <= end && (!next || t.at < next.at)) next = { id, t }; });
        if (!next) break;
        timers.delete(next.id);
        at = Math.max(at, next.t.at);
        next.t.fn();
        await settle();
      }
      at = end;
      await settle();
    }
  };
}

function app(elevation, opts) {
  const o = opts || {};
  const clock = fakeClock();
  const listeners = {}, events = [];
  const credits = { added: [], removed: [] };
  const windowListeners = {};
  const net = {
    requests: [], inits: [], aborted: [],
    answer: () => ({ status: 200, body: flat(2, 1000) }), // every tile is 2 x 2 pixels of 1,000 m unless a test says otherwise
    holds: new Map(),
    hold(url) { let release; const p = new Promise(r => { release = r; }); net.holds.set(url, { p, release }); },
    release(url) { const h = net.holds.get(url); if (h) { net.holds.delete(url); h.release(); } }
  };
  let saves = 0;
  const MB = {
    settings: elevation === undefined ? {} : { elevation },
    saveSettings() { saves++; MB.emit('providers'); },
    map: { attributionControl: { addAttribution: t => credits.added.push(t), removeAttribution: t => credits.removed.push(t) } },
    on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    emit: (ev, d) => { events.push(ev); (listeners[ev] || []).slice().forEach(fn => fn(d)); }
  };
  const canvasCalls = [];
  const ctx2d = {
    clearRect() {}, drawImage(b) { canvasCalls.push(b); },
    getImageData: () => { if (o.readThrows) throw new Error('the canvas is tainted'); return o.imageData || flat(2, 1000); }
  };
  const sandbox = {
    window: { MB, indexedDB: o.indexedDB, addEventListener: (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); } },
    navigator: { deviceMemory: o.deviceMemory || 8, onLine: true },
    document: { addEventListener() {}, createElement: () => ({ width: 0, height: 0, getContext: (kind, attrs) => { canvasCalls.push(attrs); return ctx2d; } }) },
    AbortController, Uint8ClampedArray, Blob: function (parts) { this.parts = parts; },
    console: { warn() {}, log() {}, error() {} },
    fetch: () => { throw new Error('the module must not reach the network'); },
    createImageBitmap: o.createImageBitmap || (() => { throw new Error('no image decoder in this test'); }),
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
  };
  vm.createContext(sandbox);
  vm.runInContext(read('js/elevation.js'), sandbox, { filename: 'elevation.js' });
  vm.runInContext(read('js/elevstore.js'), sandbox, { filename: 'elevstore.js' });
  const E = MB.elevation;
  E._now = MB.elevStore._now = clock.now;
  // The bytes a test answers with are already an RGBA image, unless the test brought an image decoder of its own.
  if (!o.createImageBitmap) E._decodeImage = async blob => unpack(blob.parts[0]);
  MB.elevStore._fetch = async (url, init) => {
    net.requests.push(String(url));
    net.inits.push(init);
    const held = net.holds.get(String(url));
    if (held) {
      await new Promise((resolve, reject) => {
        held.p.then(resolve);
        init.signal.addEventListener('abort', () => { net.aborted.push(String(url)); reject(abortError()); });
      });
    }
    if (init.signal.aborted) { net.aborted.push(String(url)); throw abortError(); }
    const a = net.answer(String(url));
    if (a.error) throw a.error;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, arrayBuffer: async () => pack(a.body) };
  };
  return {
    E, MB, net, clock, credits, events, canvasCalls,
    saves: () => saves,
    fire: type => (windowListeners[type] || []).forEach(fn => fn()),
    tick: ms => clock.tick(ms),
    settle
  };
}
const on = (elev, opts) => app(Object.assign({ on: true, source: 'mapterhorn' }, elev), opts);

/* ---------------------------------------------------------------- the math */

test('terrarium and mapbox pixels decode to the heights they stand for', () => {
  const E = on().E;
  // the Mount Whitney pixel, Badwater, and the Dead Sea's surface, decoded by hand from the published formula
  assert.equal(E.decode('terrarium', 145, 60, 75), 4412.29296875);
  assert.equal(E.decode('terrarium', 127, 176, 0), -80);
  assert.equal(E.decode('terrarium', 126, 80, 0), -432);
  assert.equal(E.decode('terrarium', 128, 0, 0), 0);
  // the other encoding, for a source someone adds later
  assert.equal(E.decode('mapbox', 1, 134, 160), 0);
  assert.ok(Math.abs(E.decode('mapbox', 1, 134, 161) - 0.1) < 1e-9, 'a tenth of a meter a step');
  assert.equal(E.decode('mapbox', 1, 177, 32), 1088);
});

test('a point lands in the tile the slippy-map arithmetic says, and a longitude is wrapped first', () => {
  const E = on().E;
  const mine = (lat, lng, z) => {
    const n = 2 ** z, gx = (((lng % 360) + 540) % 360) / 360 * n;
    const gy = (1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2 * n;
    return { x: Math.floor(gx), y: Math.floor(gy), fx: gx - Math.floor(gx), fy: gy - Math.floor(gy) };
  };
  for (const z of [0, 5, 12, 15]) {
    for (const p of [WHITNEY, { lat: 0, lng: 0 }, { lat: -33.9, lng: 151.2 }, { lat: 60.1, lng: 24.9 }]) {
      const got = E.locate(p.lat, p.lng, z), want = mine(p.lat, p.lng, z);
      assert.equal(got.x, want.x, `${p.lat},${p.lng} at ${z}: the column`);
      assert.equal(got.y, want.y, `${p.lat},${p.lng} at ${z}: the row`);
      assert.ok(Math.abs(got.fx - want.fx) < 1e-9 && Math.abs(got.fy - want.fy) < 1e-9, 'where inside the tile');
    }
  }
  // the tile and the fraction the Mount Whitney pixel was read from
  const w15 = E.locate(WHITNEY.lat, WHITNEY.lng, 15);
  assert.deepEqual([w15.x, w15.y], [5616, 12802]);
  assert.ok(Math.abs(w15.fx - 0.800) < 0.002 && Math.abs(w15.fy - 0.189) < 0.002, `fractions ${w15.fx}, ${w15.fy}`);
  const w12 = E.locate(WHITNEY.lat, WHITNEY.lng, 12);
  assert.deepEqual([w12.x, w12.y], [702, 1600], 'the same point, three levels out');

  // a longitude from another turn around the world is the same ground
  assert.deepEqual(E.locate(10, 190, 12), E.locate(10, -170, 12));
  assert.deepEqual(E.locate(10, -530, 12), E.locate(10, -170, 12));
  // and past the Mercator limit there are no tiles
  assert.equal(E.locate(86, 10, 12), null);
  assert.equal(E.locate(-86, 10, 12), null);
  assert.equal(E.locate(NaN, 10, 12), null);
  assert.ok(E.locate(85, 10, 12), 'inside the limit');
});

test('each source states the map zoom below which it says nothing, and the readers ask it rather than hold a number', async () => {
  // Mapterhorn from zoom 8 (the user's choice); AWS only from 11, because its coarse levels are the rock under the
  // ice sheets and not the surface.
  const a = on();
  assert.equal(a.E.minZoom('mapterhorn'), 8);
  assert.equal(a.E.minZoom('aws'), 11);
  assert.equal(a.E.minZoom(), 8, 'the one in use');

  const P = centerOf({ x: 702, y: 1600, z: 12 });
  assert.deepEqual(plain(a.E.read(P.lat, P.lng, 7.99)), nope('zoom'), 'just below the floor: nothing, and it says why');
  assert.deepEqual(plain(a.E.read(P.lat, P.lng, 8)), { state: 'loading' }, 'at the floor it is asked about');
  await a.tick(120);
  assert.equal(a.E.read(P.lat, P.lng, 8).state, 'value');

  const b = on({ source: 'aws' });
  assert.deepEqual(plain(b.E.read(P.lat, P.lng, 10.99)), nope('zoom'), 'AWS says nothing at 10.99');
  assert.deepEqual(plain(b.E.read(P.lat, P.lng, 11)), { state: 'loading' });
  await b.tick(120);
  assert.equal(b.E.read(P.lat, P.lng, 11).state, 'value');
  assert.deepEqual(b.net.requests, [aws(11, tileOf(P.lat, P.lng, 11).x, tileOf(P.lat, P.lng, 11).y)]);
  await b.tick(5000);
  assert.equal(b.net.requests.length, 1, 'and nothing was asked for below its floor');

  // the readers take the floor and the words for it from the module
  assert.match(read('js/ui.js'), /title = E\.reasonText\(r\.reason\)/, 'the status line asks what to say');
  assert.match(read('js/contextmenu.js'), /if \(!\(z >= E\.minZoom\(\)\)\) \{ MB\.toast\(E\.reasonText\('zoom'\)\); return; \}/, 'and so does the map menu');
  for (const f of ['js/ui.js', 'js/contextmenu.js']) assert.doesNotMatch(read(f), /MIN_ZOOM/, f + ': no floor of its own');
});

test('a point with no height says why, in words both readers use', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  assert.equal(a.E.reasonText('zoom'), 'Zoom in for elevation');
  assert.equal(a.E.reasonText('absent'), 'No elevation data here');
  assert.equal(a.E.reasonText('range'), 'No elevation data here');
  assert.equal(a.E.reasonText('failed'), 'Elevation is not available right now');
  assert.equal(a.E.reasonText('limit'), 'Too many elevation lookups; try again in a few minutes');
  assert.equal(a.E.reasonText('off'), 'Elevation is switched off');
  assert.equal(a.E.reasonText('something new'), 'Elevation is not available right now', 'an unknown reason still reads');
  // no reason is ever answered with nothing: a reader handed an empty text would show a blank message
  for (const reason of ['off', 'zoom', 'range', 'absent', 'failed', 'limit', undefined, null, '']) {
    assert.ok(a.E.reasonText(reason), 'words for ' + String(reason));
  }

  // and the reasons are the ones the lookups give
  assert.deepEqual(plain(a.E.read(91, 10, 13)), nope('range'), 'past the pole');
  assert.deepEqual(plain(a.E.read(40, NaN, 13)), nope('range'), 'and a point that is no point');
  await a.tick(500);
  assert.deepEqual(a.net.requests, [], 'nothing was asked for either');
  assert.deepEqual(plain(await a.E.lookup(91, 10, { zoom: 13 })), nope('range'));
  assert.deepEqual(plain(await a.E.lookup(P.lat, P.lng, { mapZoom: 5 })), nope('zoom'), 'a press at world scale is not a place');
  assert.deepEqual(plain(await app().E.lookup(P.lat, P.lng, { zoom: 13 })), nope('off'));
});

test('the level sampled for a map zoom: a 512 px tile holds the detail of the level below', () => {
  const E = on().E;
  const mapterhorn = E.source('mapterhorn'), terrain = E.source('aws');
  assert.equal(E.levelFor(mapterhorn, 13), 12);
  assert.equal(E.levelFor(mapterhorn, 5), 4);
  assert.equal(E.levelFor(mapterhorn, 20), 17, 'no deeper than the data can go');
  assert.equal(E.levelFor(mapterhorn, 0), 0, 'and never below the whole world');
  assert.equal(E.levelFor(terrain, 13), 13);
  assert.equal(E.levelFor(terrain, 18), 15);
  assert.equal(E.levelFor(terrain, 12.6), 13, 'the zoom the map is nearest to');
});

test('a value is interpolated between pixel centers, clamped at the edge of the tile it was read from', () => {
  const E = on().E;
  const grid = (size, at) => ({ size, data: Float32Array.from({ length: size * size }, (_, i) => at(i % size, Math.floor(i / size))) });
  const g = grid(4, (x, y) => 100 * x + y);
  const get = E.homeGetter(g, 0, 0);

  assert.equal(E.sample(2.5, 0.5, get), 200, 'the center of a pixel is that pixel');
  assert.equal(E.sample(3, 0.5, get), 250, 'halfway between two pixels is their mean');
  assert.equal(E.sample(2.5, 1, get), 200.5, 'and the same down the rows');
  assert.equal(E.sample(0.1, 0.1, get), 0, 'the first half pixel is clamped to the corner');
  assert.equal(E.sample(4, 0.5, get), 300, 'so is the last: the edge of the tile, not its neighbor');

  // the same point read across two tiles: the profile's getter, which is why the sampler works in global pixels
  const right = grid(4, (x, y) => 1000 + 100 * x + y);
  const across = (gx, gy) => (gx < 4 ? E.homeGetter(g, 0, 0) : E.homeGetter(right, 1, 0))(gx, gy);
  assert.equal(E.sample(4, 0.5, across), (300 + 1000) / 2, 'the shared edge is the mean of the two tiles');
  assert.equal(E.sample(2.5, 0.5, across), 200, 'and well inside one tile nothing changes');

  // Any of the four pixels with no data makes the answer no data - including one that weighs nothing, because a
  // height from three pixels of four is not a height anybody measured.
  const holey = grid(4, (x, y) => (x === 2 && y === 2 ? NaN : 5));
  const hole = E.homeGetter(holey, 0, 0);
  assert.ok(isNaN(E.sample(3, 3, hole)), 'a point whose corner pixel is empty');
  assert.ok(isNaN(E.sample(2.5, 2.5, hole)), 'the empty pixel itself');
  assert.ok(isNaN(E.sample(1.5, 2.5, hole)), 'the empty pixel at no weight across');
  assert.ok(isNaN(E.sample(2.5, 1.5, hole)), 'at no weight down');
  assert.ok(isNaN(E.sample(1.5, 1.5, hole)), 'and at no weight either way: three pixels of four is not a height');
  assert.equal(E.sample(0.5, 0.5, hole), 5, 'a point whose four pixels all have data still reads');
  assert.equal(E.sample(0.5, 2.5, hole), 5);
  assert.equal(E.sample(3.5, 3.5, hole), 5);

  // a tile further along the level: the global pixel coordinates its own grid answers
  assert.equal(E.sample(4 * 7 + 2.5, 0.5, E.homeGetter(g, 7, 0)), 200);
});

test('whole meters, or whole feet for imperial and nautical, with a leading mark when it is an average', () => {
  const E = on().E;
  const n = v => v.toLocaleString(); // (so the test holds wherever it runs)
  assert.equal(E.format(1234.6, 'metric'), n(1235) + ' m');
  assert.equal(E.format(1234, 'imperial'), n(4049) + ' ft');
  assert.equal(E.format(1234, 'nautical'), n(4049) + ' ft', 'nautical reads feet too');
  assert.equal(E.format(1234, 'metric', true), '≈ ' + n(1234) + ' m');
  assert.equal(E.format(1234, 'imperial', true), '≈ ' + n(4049) + ' ft');
  assert.equal(E.format(-432, 'metric'), n(-432) + ' m');
  assert.equal(E.format(-86, 'imperial'), n(-282) + ' ft');
  assert.equal(E.format(0, 'metric'), n(0) + ' m', 'sea level is a value');
  assert.equal(E.format(NaN, 'metric'), '');
  assert.equal(E.format(null, 'metric'), '');
  assert.equal(E.format(4412, 'metric'), n(4412) + ' m', 'grouped as the device groups numbers');
});

/* ---------------------------------------------------------------- reading a point */

test('a tile answers, and the value is the height under the point', async () => {
  const a = on();
  a.net.answer = () => ({ status: 200, body: image(4, x => 1000 + 100 * x) });
  assert.deepEqual(plain(a.E.read(WHITNEY.lat, WHITNEY.lng, 13)), { state: 'loading' }, 'nothing yet, and it has been asked for');
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600)], 'the tile the point falls in');
  const r = a.E.read(WHITNEY.lat, WHITNEY.lng, 13);
  assert.equal(r.state, 'value');
  assert.equal(r.approx, false, 'zoom 13 of Mapterhorn is the data at its own detail');
  // the middle of that tile falls between the second and third column of the ramp, so it reads between them
  const mid = centerOf({ x: 702, y: 1600, z: 12 });
  const m = a.E.read(mid.lat, mid.lng, 13);
  assert.equal(m.state, 'value', 'the same tile, no second request');
  assert.ok(Math.abs(m.m - 1150) < 1, `${m.m} is read across the ramp, not off one pixel`);
  assert.equal(a.net.requests.length, 1);
  // Whitney itself sits in the first half pixel of the tile, which is read as that pixel
  assert.ok(Math.abs(r.m - 1000) < 1, `${r.m} at the near edge of the tile`);

  // zoomed out past the data's own detail the value is marked as an average
  const out = a.E.read(WHITNEY.lat, WHITNEY.lng, 9);
  assert.equal(out.state, 'loading');
  await a.tick(120);
  assert.equal(a.net.requests.length, 2);
  assert.deepEqual(a.net.requests[1], mt(8, 43, 100), 'the level for map zoom 9');
  assert.equal(a.E.read(WHITNEY.lat, WHITNEY.lng, 9).approx, true);
  // and below map zoom 8 nothing is shown or asked for
  assert.deepEqual(plain(a.E.read(WHITNEY.lat, WHITNEY.lng, 7.9)), nope('zoom'));
  await a.tick(500);
  assert.equal(a.net.requests.length, 2, 'no request for a zoom that would answer for a county');
});

test('while it is off nothing is shown and nothing is asked for', async () => {
  const a = app();            // no setting at all: the default
  assert.deepEqual(plain(a.E.config()), { on: false, source: 'mapterhorn' });
  assert.deepEqual(plain(a.E.read(WHITNEY.lat, WHITNEY.lng, 13)), nope('off'));
  assert.equal(await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 }), null);
  await a.tick(5000);
  assert.deepEqual(a.net.requests, [], 'not one request from an install nobody switched it on in');
  assert.deepEqual(a.credits.added, [], 'and no credit on the map');

  // an unknown source id reads as the default, and so does a half-written setting
  assert.deepEqual(plain(app({ on: true, source: 'nope' }).E.config()), { on: true, source: 'mapterhorn' });
  // and anything but a stored true is off: a half-written or hand-edited setting cannot switch it on
  for (const stored of [{ on: 1 }, { on: 'false' }, { on: {} }, { on: 'yes' }]) {
    assert.equal(app(stored).E.config().on, false, JSON.stringify(stored) + ' is not on');
  }
  assert.equal(app({ on: true }).E.config().on, true);

  // switched on, the same point is asked about
  const b = on();
  assert.deepEqual(plain(b.E.read(WHITNEY.lat, WHITNEY.lng, 13)), { state: 'loading' });
  await b.tick(120);
  assert.deepEqual(b.net.requests, [mt(12, 702, 1600)]);
});

test('no data where the tile says there is none: a missing pixel, a height out of range, a tile of the wrong shape', async () => {
  const a = on();
  a.net.answer = () => ({ status: 200, body: image(4, () => 1000, { alpha: 0 }) });
  await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 });
  assert.deepEqual(plain(a.E.read(WHITNEY.lat, WHITNEY.lng, 13)), nope('absent'), 'a pixel the tile marks as empty');

  // a height no place on earth has: the bytes are not elevation
  const b = on();
  b.net.answer = () => ({ status: 200, body: image(4, () => 10000) });
  assert.equal(await b.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 }), null, '10,000 m is not a height');
  assert.deepEqual(plain(b.E.read(WHITNEY.lat, WHITNEY.lng, 13)), nope('absent'));
  const c = on();
  c.net.answer = () => ({ status: 200, body: image(4, () => -20000) });
  assert.equal(await c.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 }), null, 'and neither is 20,000 m down');
  const d = on();
  d.net.answer = () => ({ status: 200, body: image(4, () => -1000) });
  assert.equal(Math.round(await d.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 })), -1000, 'a sea floor is a value');

  // a tile that is not square: there is no telling which pixel is where
  const e = on();
  e.net.answer = () => ({ status: 200, body: image(4, () => 1000, { height: 3 }) });
  assert.equal(await e.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 }), null);
  assert.deepEqual(plain(e.E.read(WHITNEY.lat, WHITNEY.lng, 13)), nope('failed'), 'bytes that are not a tile are a failure');
  assert.equal(e.net.requests.length, 1, 'asked for once');
  // a tile of a size the record does not state still reads: its own size is what it is sampled by
  const f = on();
  f.net.answer = () => ({ status: 200, body: image(8, (x, y) => 500 + y) });
  const mid = centerOf({ x: 702, y: 1600, z: 12 }); // the middle of the tile: between the fourth and fifth of eight rows
  assert.ok(Math.abs(await f.E.at(mid.lat, mid.lng, { zoom: 13 }) - 503.5) < 0.01, 'eight rows, read at the middle');
});

/* ---------------------------------------------------------------- asking, once per tile */

test('one request per tile however many times a point is asked about', async () => {
  const a = on();
  const results = await Promise.all([0, 1, 2, 3, 4].map(i => a.E.at(WHITNEY.lat + i * 1e-6, WHITNEY.lng, { zoom: 13 })));
  assert.equal(a.net.requests.length, 1, 'five lookups in one tile, one request');
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600)]);
  results.forEach(m => assert.equal(Math.round(m), 1000));
  // and once it is cached, none at all
  assert.equal(Math.round(await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 1);
  assert.deepEqual(a.net.inits[0].mode, 'cors');
  assert.deepEqual(a.net.inits[0].credentials, 'omit');
  assert.deepEqual(a.net.inits[0].referrerPolicy, 'no-referrer');
  assert.ok(a.net.inits[0].signal, 'and it can be called off');
});

test('a pointer sweeping over tiles asks for none of them: only the tile it stops on', async () => {
  const a = on();
  const tiles = [];
  for (let i = 0; i < 10; i++) tiles.push(centerOf({ x: 700 + i, y: 1600, z: 12 }));
  for (let i = 0; i < 50; i++) {
    const p = tiles[i % tiles.length];
    assert.deepEqual(plain(a.E.read(p.lat, p.lng, 13)), { state: 'loading' });
    await a.tick(2); // 50 reads over 100 ms: less than the dwell
  }
  assert.deepEqual(a.net.requests, [], 'nothing asked for during the sweep');
  await a.tick(120);
  assert.equal(a.net.requests.length, 1, 'the tile it came to rest on');
  assert.equal(a.net.requests[0], mt(12, 709, 1600));
  await a.E.idle();
});

test('a request only the pointer wanted is called off when it moves on; one a lookup wanted is not', async () => {
  const a = on();
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 });
  a.net.hold(mt(12, 702, 1600));
  a.E.read(A.lat, A.lng, 13);
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600)]);
  assert.deepEqual(a.net.aborted, []);
  a.E.read(B.lat, B.lng, 13);           // the pointer has moved to another tile
  await a.settle();
  assert.deepEqual(a.net.aborted, [mt(12, 702, 1600)], 'the tile it left is no longer being waited for');
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600), mt(12, 703, 1600)]);

  // a lookup's own request belongs to the caller, not to the pointer
  const b = on();
  const C = centerOf({ x: 100, y: 200, z: 12 }), D = centerOf({ x: 101, y: 200, z: 12 });
  b.net.hold(mt(12, 100, 200));
  const pending = b.E.at(C.lat, C.lng, { zoom: 13 });
  await b.settle();
  b.E.read(D.lat, D.lng, 13);
  await b.tick(200);
  assert.deepEqual(b.net.aborted, [], 'the lookup is still running');
  b.net.release(mt(12, 100, 200));
  assert.equal(Math.round(await pending), 1000);
});

test('at most two requests in flight for the readout', async () => {
  const a = on();
  const pts = [702, 703, 704].map(x => centerOf({ x, y: 1600, z: 12 }));
  const urls = [702, 703, 704].map(x => mt(12, x, 1600));
  urls.forEach(u => a.net.hold(u));
  const lookups = [];
  for (let i = 0; i < 2; i++) {
    a.E.read(pts[i].lat, pts[i].lng, 13);
    await a.tick(120);
    lookups.push(a.E.at(pts[i].lat, pts[i].lng, { zoom: 13 })); // asked for by a lookup too: not the pointer's to call off
    await a.settle();
  }
  assert.deepEqual(a.net.requests, urls.slice(0, 2));
  assert.deepEqual(a.net.aborted, [], 'neither was called off: a lookup wants them as well');

  a.E.read(pts[2].lat, pts[2].lng, 13);
  await a.tick(300);
  assert.deepEqual(a.net.requests, urls.slice(0, 2), 'the third waits: two is as many as the readout asks at once');
  assert.deepEqual(plain(a.E.read(pts[2].lat, pts[2].lng, 13)), { state: 'loading' });

  a.net.release(urls[0]);
  await a.settle();
  await a.tick(0);
  assert.deepEqual(a.net.requests, urls, 'a slot came free and the third went out');
  a.net.release(urls[1]); a.net.release(urls[2]);
  await Promise.all(lookups);
  await a.settle();
});

test('a value shown always belongs to the point it is shown for, whatever arrives meanwhile', async () => {
  const a = on();
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 }), C = centerOf({ x: 704, y: 1600, z: 12 });
  a.net.answer = url => ({ status: 200, body: flat(2, url === mt(12, 702, 1600) ? 4000 : 2000) });
  a.net.hold(mt(12, 702, 1600));

  await a.E.at(B.lat, B.lng, { zoom: 13 });                 // B is in hand
  const slow = a.E.at(A.lat, A.lng, { zoom: 13 });          // A is slow, and not the pointer's to call off
  await a.settle();
  assert.equal(a.E.read(B.lat, B.lng, 13).m, 2000, 'the pointer is at B');

  const seen = [];
  a.MB.on('elevation', () => { seen.push(a.E.read(B.lat, B.lng, 13)); seen.push(a.E.read(C.lat, C.lng, 13)); });
  a.net.release(mt(12, 702, 1600));
  assert.equal(Math.round(await slow), 4000, 'A did arrive');
  await a.settle();

  assert.ok(seen.length >= 2, 'the readout was told to recompute');
  seen.filter((_, i) => i % 2 === 0).forEach(r => assert.deepEqual(plain(r), { state: 'value', m: 2000, approx: false }, 'B keeps its own height'));
  seen.filter((_, i) => i % 2 === 1).forEach(r => assert.equal(r.state !== 'value', true, 'and a point with no tile shows nothing, not what just arrived'));
  assert.equal(a.E.read(C.lat, C.lng, 13).state !== 'value', true);
});

/* ---------------------------------------------------------------- how deep the data goes */

test('where Mapterhorn has no data that deep it says so, and the square is remembered', async () => {
  const a = on();
  const deep = tileOf(WHITNEY.lat, WHITNEY.lng, 14); // 2808 / 6401, inside the zoom-12 square 702 / 1600
  assert.deepEqual([deep.x, deep.y], [2808, 6401]);
  a.net.answer = url => (url === mt(14, 2808, 6401) ? { status: 404 } : { status: 200, body: flat(2, 1000) });

  a.E.read(WHITNEY.lat, WHITNEY.lng, 15); // map zoom 15 wants level 14
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(14, 2808, 6401), mt(13, 1404, 3200)], 'one level up, asked for at once');
  assert.equal(a.E.read(WHITNEY.lat, WHITNEY.lng, 15).state, 'value');

  // another tile in the same square: level 13 straight away, because the square is known not to go deeper
  const near = centerOf({ x: 2810, y: 6401, z: 14 });
  assert.equal(tileOf(near.lat, near.lng, 12).x, 702, 'still the same zoom-12 square');
  a.net.requests.length = 0;
  a.E.read(near.lat, near.lng, 15);
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(13, 1405, 3200)], 'no second knock at a level that is not there');

  // and a cap says how deep the square goes, not which level to sample: zoomed out, the coarser level is the one asked for
  a.net.requests.length = 0;
  a.E.read(WHITNEY.lat, WHITNEY.lng, 13);
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600)], 'the level the zoom calls for, which is above the cap');
  await a.E.idle();

  // the same where the square goes deeper than the zoom calls for: a cap limits, it does not choose
  const b = on();
  b.net.answer = url => (/\.com\/17\//.test(url) ? { status: 404 } : { status: 200, body: flat(2, 1000) });
  assert.equal(Math.round(await b.E.at(WHITNEY.lat, WHITNEY.lng)), 1000, 'a lookup at full detail settles for level 16');
  b.net.requests.length = 0;
  b.E.read(WHITNEY.lat, WHITNEY.lng, 15); // map zoom 15 wants level 14, far above that square's cap of 16
  await b.tick(120);
  assert.deepEqual(b.net.requests, [mt(14, 2808, 6401)], 'level 14, not the deepest the square is known to have');
  await b.E.idle();
});

test('a tile that is simply not there (open ocean) is no value, and is not asked for again', async () => {
  const a = on();
  a.net.answer = () => ({ status: 404 });
  const ocean = { lat: 30, lng: -40 };
  a.E.read(ocean.lat, ocean.lng, 13); // level 12: as deep as the worldwide data goes
  await a.tick(120);
  assert.deepEqual(a.net.requests, [mt(12, tileOf(ocean.lat, ocean.lng, 12).x, tileOf(ocean.lat, ocean.lng, 12).y)]);
  assert.deepEqual(plain(a.E.read(ocean.lat, ocean.lng, 13)), nope('absent'), 'a 404 at the worldwide level is no data');
  await a.tick(60000);
  assert.equal(a.net.requests.length, 1, 'and it is not asked for again');
  assert.equal(await a.E.at(ocean.lat, ocean.lng, { zoom: 13 }), null);
  assert.equal(a.net.requests.length, 1);
});

test('AWS Terrain Tiles is never asked past the level it states', async () => {
  const a = on({ source: 'aws' });
  a.E.read(WHITNEY.lat, WHITNEY.lng, 18);
  await a.tick(120);
  const t = tileOf(WHITNEY.lat, WHITNEY.lng, 15);
  assert.deepEqual(a.net.requests, [aws(15, t.x, t.y)], 'zoom 15, not 16');
  assert.equal(a.E.read(WHITNEY.lat, WHITNEY.lng, 18).approx, false);
  a.E.read(WHITNEY.lat, WHITNEY.lng, 12);
  await a.tick(120);
  assert.equal(a.E.read(WHITNEY.lat, WHITNEY.lng, 12).approx, true, 'its worldwide detail starts at 13');
  assert.equal(a.net.requests.length, 2, 'the level below, asked for in its turn');
});

/* ---------------------------------------------------------------- when it goes wrong */

test('a failure is no value, is left alone for fifteen seconds, and is tried again when the connection returns', async () => {
  const a = on();
  a.E.init();
  a.net.answer = () => ({ status: 500 });
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 1);
  assert.deepEqual(plain(a.E.read(P.lat, P.lng, 13)), nope('failed'), 'a server error is no height, not a wrong one');

  await a.tick(14000);
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 1, 'not hammered while it is broken');

  await a.tick(2000); // past fifteen seconds
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 2, 'then tried once more');

  // a connection that died and came back: no waiting
  a.fire('online');
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 3, 'back online, tried again at once');

  // a network error and a decoder that cannot make sense of the bytes are failures too
  const b = on();
  b.net.answer = () => ({ error: new TypeError('Failed to fetch') });
  assert.equal(await b.E.at(P.lat, P.lng, { zoom: 13 }), null);
  assert.deepEqual(plain(b.E.read(P.lat, P.lng, 13)), nope('failed'));
  const c = on();
  c.net.answer = () => ({ status: 200, body: flat(2, 1000) });
  c.E._decodeImage = async () => { const e = new Error('garbage'); e.name = 'InvalidStateError'; throw e; };
  assert.equal(await c.E.at(P.lat, P.lng, { zoom: 13 }), null);
  assert.deepEqual(plain(c.E.read(P.lat, P.lng, 13)), nope('failed'));
});

test('the cache holds what it is allowed to and gives up the tile used longest ago', async () => {
  const a = on();
  a.MB.elevStore._memory = 0; // the store keeps nothing, so what this module gave up shows as a request
  a.E._budget = 2 * 2 * 2 * 4 + 8; // two 2 x 2 grids and no more
  const pts = [702, 703, 704].map(x => centerOf({ x, y: 1600, z: 12 }));
  for (const p of pts) await a.E.at(p.lat, p.lng, { zoom: 13 });
  assert.equal(a.net.requests.length, 3);
  assert.ok(a.E._stats().bytes <= a.E._budget, `${a.E._stats().bytes} bytes within the bound`);
  assert.equal(a.E._stats().tiles, 2);

  await a.MB.elevStore.flush();  // (nor does it have one waiting to be written)

  await a.E.at(pts[2].lat, pts[2].lng, { zoom: 13 });
  assert.equal(a.net.requests.length, 3, 'the newest is still in hand');
  await a.E.at(pts[0].lat, pts[0].lng, { zoom: 13 });
  assert.equal(a.net.requests.length, 4, 'the one used longest ago was given up and is asked for again');
  assert.ok(a.E._stats().bytes <= a.E._budget);

  // a device that says it is short of memory is given a smaller bound
  assert.ok(app({ on: true }, { deviceMemory: 4 }).E._budget < app({ on: true }, { deviceMemory: 8 }).E._budget);
});

test('a runaway asks no more than three hundred tiles in ten minutes', async () => {
  const a = on();
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 12) });
  for (let i = 0; i < 300; i++) assert.equal(Math.round(await a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 300);

  const over = pt(300);
  assert.equal(await a.E.at(over.lat, over.lng, { zoom: 13 }), null, 'the next one is refused');
  assert.equal(a.net.requests.length, 300);
  assert.deepEqual(plain(a.E.read(over.lat, over.lng, 13)), nope('limit'), 'and the readout says nothing rather than asking');
  assert.deepEqual(plain(await a.E.lookup(over.lat, over.lng, { zoom: 13 })), nope('limit'), 'a lookup is told the same thing');
  await a.tick(5000);
  assert.equal(a.net.requests.length, 300);

  await a.tick(10 * 60 * 1000); // the window has gone by
  assert.equal(Math.round(await a.E.at(over.lat, over.lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 301);
});

/* ---------------------------------------------------------------- the switch and the credit */

test('the source is credited while it is on, and the credit put up is the one taken down', async () => {
  const a = on();
  a.E.init();
  assert.equal(a.credits.added.length, 1);
  assert.match(a.credits.added[0], /Mapterhorn/);
  assert.deepEqual(a.credits.removed, []);

  a.E.set({ source: 'aws' });
  assert.deepEqual(a.credits.removed, [a.credits.added[0]], 'the old one comes down first');
  assert.equal(a.credits.added.length, 2);
  assert.match(a.credits.added[1], /Mapzen/);
  assert.doesNotMatch(a.credits.added[1], /Mapterhorn/);
  assert.equal(a.saves(), 1, 'and the choice is kept on the device');
  assert.deepEqual(plain(a.MB.settings.elevation), { on: true, source: 'aws' });

  a.E.set({ on: false });
  assert.deepEqual(a.credits.removed, [a.credits.added[0], a.credits.added[1]]);
  assert.equal(a.credits.added.length, 2, 'nothing goes up while it is off');
  a.E.set({ on: false });
  assert.equal(a.credits.removed.length, 2, 'off again changes nothing');
  a.E.set({ on: true });
  assert.equal(a.credits.added.length, 3);
  assert.equal(a.credits.added.filter(t => /Mapzen/.test(t)).length, 2, 'the source it was left on');

  // every credit that went up came down again, so the map's own count stays right
  const up = a.credits.added.slice();
  a.E.set({ on: false });
  assert.deepEqual(a.credits.removed.length, up.length);

  // an install that never turns it on never credits anything
  const off = app();
  off.E.init();
  assert.deepEqual(off.credits.added, []);
});

test('a change of setting stops what the pointer had started and forgets the failures', async () => {
  const a = on();
  a.net.answer = () => ({ status: 500 });
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 1);
  a.net.answer = () => ({ status: 200, body: flat(2, 1000) });
  a.E.set({ source: 'aws' });
  a.E.set({ source: 'mapterhorn' });
  a.E.read(P.lat, P.lng, 13);
  await a.tick(120);
  assert.equal(a.net.requests.length, 2, 'the failure was forgotten with the setting');
  assert.equal(a.E.read(P.lat, P.lng, 13).state, 'value');
});

/* ---------------------------------------------------------------- the real decoder */

test('the tile is decoded with the browser kept out of the color, and without the options where they are refused', async () => {
  const seen = [];
  const bitmap = { width: 2, height: 2, closed: false, close() { this.closed = true; } };
  const a = on({}, { createImageBitmap: async (blob, opts) => { seen.push(opts); return bitmap; }, imageData: flat(2, 7) });
  const img = await a.E._decodeImage({ bytes: 1 });
  assert.equal(seen.length, 1);
  assert.deepEqual(plain(seen[0]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }, 'no color management, no premultiplied alpha');
  assert.equal(img.width, 2);
  assert.equal(bitmap.closed, true, 'the bitmap is let go of');
  assert.ok(a.canvasCalls.some(c => c && c.willReadFrequently === true), 'the canvas is read from, over and over');

  // older Safari refuses the options themselves: ask again without them
  let first = true;
  const b = on({}, {
    createImageBitmap: async (blob, opts) => { seen.push(opts); if (first) { first = false; throw new TypeError('bad options'); } return { width: 2, height: 2, close() {} }; },
    imageData: flat(2, 7)
  });
  seen.length = 0;
  const img2 = await b.E._decodeImage({ bytes: 1 });
  assert.equal(seen.length, 2, 'asked twice');
  assert.deepEqual(plain(seen[0]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  assert.equal(seen[1], undefined, 'the second try carries no options');
  assert.equal(img2.width, 2);

  // anything else is the bytes being wrong, and that is a failed tile, not something to try twice
  const c = on({}, { createImageBitmap: async () => { const e = new Error('garbage'); e.name = 'InvalidStateError'; throw e; } });
  await assert.rejects(() => c.E._decodeImage({ bytes: 1 }), /garbage/);
});

/* ---------------------------------------------------------------- the page */

test('the page and the service worker load the module, and the app starts it', () => {
  const html = read('index.html');
  assert.match(html, /<script src="js\/tiles\.js"><\/script>\s*<script src="js\/elevation\.js"><\/script>/, 'after the tile helpers');
  assert.match(html, /<script src="js\/elevation\.js"><\/script>[\s\S]*<script src="js\/ui\.js">/, 'and before the interface that reads it');
  assert.match(read('sw.js'), /'\.\/js\/elevation\.js'/, 'the shell the service worker keeps');
  assert.match(read('js/app.js'), /MB\.offline\.init\(\);\s*MB\.elevation\.init\(\);/, 'started with the rest');
});

/* ---------------------------------------------------------------- the walk up to the level that is there */

test('while the service is walking up to the level it has, the readout says loading and never "no data"', async () => {
  const a = on();
  // the data here stops at level 12: levels 14 and 13 answer 404, each in its own turn (held, as a network is)
  a.net.answer = url => (url === mt(14, 2808, 6401) || url === mt(13, 1404, 3200) ? { status: 404 } : { status: 200, body: flat(2, 1000) });
  a.net.hold(mt(14, 2808, 6401));
  a.net.hold(mt(13, 1404, 3200));

  const seen = [];
  const look = () => seen.push(plain(a.E.read(WHITNEY.lat, WHITNEY.lng, 15))); // the point the status line is showing
  a.MB.on('elevation', look);
  look();
  await a.tick(120);
  a.net.release(mt(14, 2808, 6401));
  await a.settle();
  await a.tick(120);
  a.net.release(mt(13, 1404, 3200));
  await a.settle();
  await a.tick(120);
  look();

  assert.equal(seen[seen.length - 1].state, 'value', 'it ends with the height from the level that is there');
  const upTo = seen.slice(0, seen.findIndex(r => r.state === 'value'));
  assert.deepEqual(upTo.filter(r => r.state === 'none'), [],
    'nothing says "no elevation here" while the walk is still going: ' + JSON.stringify(seen));
  assert.ok(upTo.length >= 2, 'and the walk really took several turns');
  await a.E.idle();
});

test('a square is never thought deeper than it has already been found to be', async () => {
  const a = on();
  const P = centerOf({ x: 2808, y: 6401, z: 14 });
  const deepest = tileOf(P.lat, P.lng, 17), url17 = mt(17, deepest.x, deepest.y);
  // this square stops at level 13; the one level in between is a server error, so a cap put back above 13 would
  // leave the readout with nothing although level 13 is in hand
  const byLevel = { 17: { status: 404 }, 16: { status: 500 }, 15: { status: 404 }, 14: { status: 404 } };
  a.net.answer = u => byLevel[Number(u.match(/\.com\/(\d+)\//)[1])] || { status: 200, body: flat(2, 1000) };
  a.net.hold(url17);

  const deep = a.E.lookup(P.lat, P.lng);  // no zoom: the source's full detail, and slow
  await a.settle();
  a.E.read(P.lat, P.lng, 15);             // meanwhile the pointer learns where the data stops
  await a.tick(120);
  assert.equal(a.E.read(P.lat, P.lng, 15).state, 'value', 'the pointer has its height from level 13');

  a.net.release(url17);
  assert.equal((await deep).state, 'none', 'the deep lookup found nothing');
  await a.settle();
  assert.equal(a.E.read(P.lat, P.lng, 15).state, 'value', 'and the deeper 404 did not put the cap back over level 13');
  await a.tick(200);
  await a.E.idle();
});

/* ---------------------------------------------------------------- numbers that are not numbers */

test('a zoom or a point that is not a number is refused, never walked or requested', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  // (a zoom left out altogether is not a bad zoom: it means the source's full detail, tested on its own below)
  for (const bad of [NaN, Infinity, -Infinity, 'twelve', {}]) {
    assert.equal(a.E.levelFor(a.E.source('mapterhorn'), bad), null, 'levelFor ' + String(bad));
    assert.equal(await a.E.at(P.lat, P.lng, { zoom: bad }), null, 'at ' + String(bad));
    assert.equal(a.E.read(P.lat, P.lng, bad).state, 'none', 'read ' + String(bad));
    assert.equal(a.E.locate(P.lat, P.lng, bad), null, 'locate at level ' + String(bad));
  }
  for (const bad of [null, undefined]) {
    assert.equal(a.E.levelFor(a.E.source('mapterhorn'), bad), null, 'levelFor ' + String(bad));
    assert.equal(a.E.read(P.lat, P.lng, bad).state, 'none', 'read ' + String(bad));
    assert.equal(a.E.locate(P.lat, P.lng, bad), null, 'locate at level ' + String(bad));
  }
  for (const bad of [NaN, Infinity, null, 'north']) {
    assert.equal(a.E.locate(bad, 10, 12), null, 'latitude ' + String(bad));
    assert.equal(a.E.locate(40, bad, 12), null, 'longitude ' + String(bad));
    assert.equal(await a.E.at(40, bad, { zoom: 13 }), null);
  }
  await a.tick(5000);
  assert.deepEqual(a.net.requests, [], 'not one address was built from a value that is not a number');

  // a source record that does not say how deep it goes is not walked below the whole world
  const b = on();
  const broken = Object.assign({}, b.E.source('mapterhorn'), { id: 'broken', maxZoom: undefined, deepZoom: undefined });
  assert.equal(b.E.levelFor(broken, 13), null, 'no depth, no level');
  await b.tick(1000);
  assert.deepEqual(b.net.requests, []);
});

/* ---------------------------------------------------------------- nothing after it is switched off */

test('switched off, nothing more is asked for and what was in flight is called off', async () => {
  const a = on();
  const P = centerOf({ x: 2808, y: 6401, z: 14 });
  const deepest = tileOf(P.lat, P.lng, 17), url17 = mt(17, deepest.x, deepest.y);
  a.net.answer = u => (/\.com\/1[4-7]\//.test(u) ? { status: 404 } : { status: 200, body: flat(2, 1000) });
  a.net.hold(url17);
  const deep = a.E.lookup(P.lat, P.lng); // a walk that would knock at five levels
  await a.settle();
  assert.deepEqual(a.net.requests, [url17], 'the first knock went out');

  a.E.set({ on: false });
  await a.settle();
  assert.deepEqual(a.net.aborted, [url17], 'what was in flight was called off');
  assert.deepEqual(plain(await deep), nope('canceled'), 'the user switched it off: their change is the answer');
  await a.tick(5000);
  assert.equal(a.net.requests.length, 1, 'and the walk did not carry on without the switch');
  assert.deepEqual(plain(a.E.read(P.lat, P.lng, 15)), nope('off'));
});

// This is the only test that holds the switch gate in fetchTile in place (nothing else can reach a request made
// after the switch went off): do not take it for a repeat of the "while it is off" test above.
test('lookups still waiting their turn when it is switched off are never asked for', async () => {
  const a = on();
  const y = tileOf(45, 0, 12).y;
  const urls = [];
  for (let i = 0; i < 20; i++) { urls.push(mt(12, i, y)); a.net.hold(urls[i]); }
  const all = [];
  for (let i = 0; i < 20; i++) all.push(a.E.at(45, lngAt(i + 0.5, 12), { zoom: 13 }));
  await a.settle();
  assert.equal(a.net.requests.length, 6, 'six went out, fourteen are waiting their turn');

  a.E.set({ on: false });
  urls.forEach(u => a.net.release(u));
  assert.deepEqual(await Promise.all(all), new Array(20).fill(null), 'none of them has a height to give');
  await a.settle();
  assert.equal(a.net.requests.length, 6, 'and not one of the waiting ones left the device');
});

/* ---------------------------------------------------------------- the pointer's want, let go of */

test('a want is let go of when the point cannot be read, when the setting changes, and when the readout hides', async () => {
  const cases = [
    ['below the floor', a => a.E.read(0, 0, 5)],
    ['past the Mercator limit', a => a.E.read(89, 0, 13)],
    ['switched off', a => { a.E.set({ on: false }); }],
    ['the source changed', a => { a.E.set({ source: 'aws' }); }], // (the old source's tile is nobody's want now)
    ['the readout hidden', a => a.E.pause()]
  ];
  for (const [what, act] of cases) {
    const a = on();
    const P = centerOf({ x: 702, y: 1600, z: 12 });
    a.E.read(P.lat, P.lng, 13);
    act(a);
    await a.tick(500);
    assert.deepEqual(a.net.requests, [], 'nothing was asked for after ' + what);
  }

  // and a request already in flight for the pointer is called off too, not left to answer nobody
  const z = on();
  const Q = centerOf({ x: 702, y: 1600, z: 12 });
  z.net.hold(mt(12, 702, 1600));
  z.E.read(Q.lat, Q.lng, 13);
  await z.tick(120);
  assert.deepEqual(z.net.requests, [mt(12, 702, 1600)]);
  z.E.read(Q.lat, Q.lng, 5); // the map zoomed out past the floor
  await z.settle();
  assert.deepEqual(z.net.aborted, [mt(12, 702, 1600)], 'the tile nobody is waiting for any more');

  // a tile in hand for the new point also drops the want for the old one
  const b = on();
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 });
  await b.E.at(B.lat, B.lng, { zoom: 13 });
  b.net.requests.length = 0;
  b.E.read(A.lat, A.lng, 13);          // wanted, waiting out the dwell
  assert.equal(b.E.read(B.lat, B.lng, 13).state, 'value', 'the pointer moved to a tile already in hand');
  await b.tick(500);
  assert.deepEqual(b.net.requests, [], 'so the tile it left is not asked for');
});

test('a request called off is not the answer to the next asking: a fresh one goes out', async () => {
  const a = on();
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 });
  a.net.hold(mt(12, 702, 1600));
  a.E.read(A.lat, A.lng, 13);
  await a.tick(120);
  a.E.read(B.lat, B.lng, 13);          // the pointer leaves: the first request is called off
  // and a lookup wants that very tile in the same breath, before the called-off request has even answered
  const fresh = a.E.at(A.lat, A.lng, { zoom: 13 });
  await a.settle();
  assert.deepEqual(a.net.aborted, [mt(12, 702, 1600)]);

  // a third asker, once the called-off one has finished tidying up, joins the fresh request rather than making a
  // third: the one that was called off must not take the fresh one's place with it
  const alsoWants = a.E.at(A.lat, A.lng, { zoom: 13 });
  a.net.release(mt(12, 702, 1600));
  const m = await fresh;
  assert.equal(Math.round(m), 1000, 'it is fetched again rather than given the called-off answer');
  assert.equal(Math.round(await alsoWants), 1000);
  assert.equal(a.net.requests.filter(u => u === mt(12, 702, 1600)).length, 2, 'the called-off one and the fresh one, no more');
  // and an aborted tile is not held back as a failure
  assert.ok(!a.net.aborted.includes(mt(12, 703, 1600)));
  await a.tick(200); // (the pointer still wants B: let its dwell run out before waiting for quiet)
  await a.E.idle();
});

test('a tile the pointer gave up on is asked again at once, not held back for fifteen seconds', async () => {
  const a = on();
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 });
  a.net.hold(mt(12, 702, 1600));
  a.E.read(A.lat, A.lng, 13);
  await a.tick(120);
  a.E.read(B.lat, B.lng, 13);
  await a.settle();
  a.net.release(mt(12, 702, 1600));
  await a.settle();
  a.E.read(A.lat, A.lng, 13);          // back again right away
  await a.tick(120);
  assert.equal(a.net.requests.filter(u => u === mt(12, 702, 1600)).length, 2, 'an abort is not a failure');
  await a.E.idle();
});

/* ---------------------------------------------------------------- the dwell, the fuse, the lookups */

test('the dwell is 120 ms to the millisecond', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  a.E.read(P.lat, P.lng, 13);
  await a.tick(119);
  assert.deepEqual(a.net.requests, [], 'not yet at 119 ms');
  await a.tick(1);
  assert.deepEqual(a.net.requests, [mt(12, 702, 1600)], 'and asked for at 120');
  await a.E.idle();
});

test('a want refused out of hand still reaches the readout, so it is not left waiting', async () => {
  const a = on();
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 12) });
  for (let i = 0; i < 300; i++) await a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 }); // the fuse is now full
  const over = pt(300);
  const events = [];
  a.MB.on('elevation', () => events.push(plain(a.E.read(over.lat, over.lng, 13))));
  assert.deepEqual(plain(a.E.read(over.lat, over.lng, 13)), nope('limit'), 'read sees the fuse itself');

  // and a want that was already waiting when the fuse filled is told how it ended
  const b = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  b.E.read(P.lat, P.lng, 13);
  const told = [];
  b.MB.on('elevation', () => told.push(plain(b.E.read(P.lat, P.lng, 13))));
  for (let i = 0; i < 300; i++) await b.E.at(pt(i).lat, pt(i).lng, { zoom: 13 });
  told.length = 0;
  await b.tick(120); // the dwell runs out with no room left to ask
  assert.ok(told.length >= 1, 'the readout was told');
  assert.deepEqual(told[told.length - 1], nope('limit'), 'and it says why, rather than "…" for ever');
});

test('the fuse counts the ground, not the tiles: a 256 px source is allowed four times as many', async () => {
  const a = on({ source: 'aws' });
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 13) });
  for (let i = 0; i < 1200; i++) assert.equal(Math.round(await a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 1200);
  const over = pt(1200);
  assert.equal(await a.E.at(over.lat, over.lng, { zoom: 13 }), null, 'the next one is refused');
  assert.deepEqual(plain(a.E.read(over.lat, over.lng, 13)), nope('limit'));
  assert.equal(a.net.requests.length, 1200);
});

test('the fuse window is ten minutes', async () => {
  const a = on();
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 12) });
  for (let i = 0; i < 300; i++) await a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 });
  const over = pt(300);
  assert.equal(await a.E.at(over.lat, over.lng, { zoom: 13 }), null);
  await a.tick(10 * 60 * 1000 - 10);
  assert.equal(await a.E.at(over.lat, over.lng, { zoom: 13 }), null, 'still refused ten milliseconds short of the window');
  assert.equal(a.net.requests.length, 300);
  await a.tick(20);
  assert.equal(Math.round(await a.E.at(over.lat, over.lng, { zoom: 13 })), 1000, 'and allowed once the window has gone by');
});

test('however many lookups are asked for at once, only a few tiles are fetched at a time', async () => {
  const a = on();
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 12) });
  const urls = [];
  for (let i = 0; i < 20; i++) { urls.push(mt(12, i, tileOf(45, 0, 12).y)); a.net.hold(urls[i]); }
  const all = [];
  for (let i = 0; i < 20; i++) all.push(a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 }));
  await a.settle();
  assert.equal(a.net.requests.length, 6, 'six at a time, the rest wait their turn');

  a.net.release(a.net.requests[0]);
  await a.settle();
  assert.equal(a.net.requests.length, 7, 'one answered, the next went out');
  urls.forEach(u => a.net.release(u));
  const got = await Promise.all(all);
  assert.equal(a.net.requests.length, 20, 'and in the end every one of them was asked for');
  got.forEach(m => assert.equal(Math.round(m), 1000));
});

/* ---------------------------------------------------------------- the rules about no data */

test('a pixel is data only if the tile says so and the height is one the earth has', async () => {
  // any alpha below opaque is a pixel the tile is not answering for
  for (const alpha of [0, 1, 128, 254]) {
    const a = on();
    a.net.answer = () => ({ status: 200, body: image(4, () => 1000, { alpha }) });
    assert.equal(await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 }), null, 'alpha ' + alpha);
  }
  // the limits themselves are data; a step past them is not
  const cases = [[9000, true], [9001, false], [-12000, true], [-12001, false]];
  for (const [m, isData] of cases) {
    const a = on();
    a.net.answer = () => ({ status: 200, body: image(4, () => m) });
    const got = await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 });
    assert.equal(got != null, isData, m + ' m');
    if (isData) assert.ok(Math.abs(got - m) < 0.01);
  }
  // a neighbor with no data counts even where it weighs nothing: a height from three pixels is not a height
  const E = on().E;
  const g = { size: 4, data: Float32Array.from({ length: 16 }, (_, i) => (i === 5 ? NaN : 100)) };
  assert.ok(isNaN(E.sample(1.5, 0.5, E.homeGetter(g, 0, 0))), 'the empty pixel is one of the four, at no weight');
  assert.equal(E.sample(3.5, 3.5, E.homeGetter(g, 0, 0)), 100, 'and away from it the height reads');
});

/* ---------------------------------------------------------------- the small print */

test('a height just below zero reads as zero, never as "-0 m"', () => {
  const E = on().E;
  const zero = (0).toLocaleString();
  for (const m of [-0.3, -0.1, -0.49, -0.0001]) {
    assert.equal(E.format(m, 'metric'), zero + ' m', m + ' m');
    assert.equal(E.format(m, 'metric', true), '≈ ' + zero + ' m', m + ' m, as an average');
  }
  for (const m of [-0.1, -0.15, -0.0001]) { // (a tenth of a meter is a third of a foot)
    assert.equal(E.format(m, 'imperial'), zero + ' ft', m + ' m in feet');
    assert.equal(E.format(m, 'nautical'), zero + ' ft', m + ' m in feet');
  }
  assert.equal(E.format(-0.6, 'metric'), (-1).toLocaleString() + ' m', 'and a meter down is still a meter down');
  assert.equal(E.format(-0.3, 'imperial'), (-1).toLocaleString() + ' ft', 'and so is a foot');
});

test('a lookup asks at the source\'s own full detail when no zoom is given', async () => {
  const a = on();
  await a.E.at(WHITNEY.lat, WHITNEY.lng);
  assert.deepEqual(a.net.requests, [mt(17, tileOf(WHITNEY.lat, WHITNEY.lng, 17).x, tileOf(WHITNEY.lat, WHITNEY.lng, 17).y)],
    'as deep as Mapterhorn ever goes, not the level it is sure of');
  const b = on({ source: 'aws' });
  await b.E.at(WHITNEY.lat, WHITNEY.lng);
  assert.deepEqual(b.net.requests, [aws(15, tileOf(WHITNEY.lat, WHITNEY.lng, 15).x, tileOf(WHITNEY.lat, WHITNEY.lng, 15).y)]);
  // a lookup at full detail is never an average: it read the data at its own detail, so there is no "≈" to show
  assert.equal((await b.E.lookup(WHITNEY.lat, WHITNEY.lng)).approx, false);
});

test('a lookup given a zoom says whether the height it found is an average over a larger patch', async () => {
  const a = on();
  assert.equal((await a.E.lookup(WHITNEY.lat, WHITNEY.lng, { zoom: 13 })).approx, false, 'zoom 13 is Mapterhorn at its own detail');
  assert.equal((await a.E.lookup(WHITNEY.lat, WHITNEY.lng, { zoom: 9 })).approx, true, 'zoomed out, it is an average');
  const b = on({ source: 'aws' });
  assert.equal((await b.E.lookup(WHITNEY.lat, WHITNEY.lng, { zoom: 14 })).approx, false);
  assert.equal((await b.E.lookup(WHITNEY.lat, WHITNEY.lng, { zoom: 12 })).approx, true, 'its worldwide detail starts at 13');
});

test('a height from a level above is read at that level\'s own position, not the one that was asked for', async () => {
  const a = on();
  // the deep level is not there; the level above is a ramp, so reading it at the wrong position shows up
  a.net.answer = url => (url === mt(14, 2808, 6401) ? { status: 404 } : { status: 200, body: image(16, x => 1000 + 10 * x) });
  const P = centerOf({ x: 2808, y: 6401, z: 14 });
  const m = await a.E.at(P.lat, P.lng, { zoom: 15 });
  const loc = a.E.locate(P.lat, P.lng, 13);
  const want = 1000 + 10 * (loc.fx * 16 - 0.5);
  assert.ok(Math.abs(m - want) < 0.01, `${m} is level 13's own ${want}, not the deeper level's position`);
});

test('a tile that failed is left alone for a lookup too, not only for the pointer', async () => {
  const a = on();
  a.net.answer = () => ({ status: 500 });
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  assert.equal(await a.E.at(P.lat, P.lng, { zoom: 13 }), null);
  assert.equal(a.net.requests.length, 1);
  assert.equal(await a.E.at(P.lat, P.lng, { zoom: 13 }), null);
  assert.equal(a.net.requests.length, 1, 'not asked again while it is still in its fifteen seconds');
  assert.deepEqual(plain(await a.E.lookup(P.lat, P.lng, { zoom: 13 })), nope('failed'), 'and it says why');
  await a.tick(15001);
  assert.equal(Math.round(await a.E.at(P.lat, P.lng, { zoom: 13 }) || 0), 0, 'after that it may be tried again');
  assert.equal(a.net.requests.length, 2);
});

test('the cache gives up the tile that has not been read for longest, not the one fetched first', async () => {
  const a = on();
  a.MB.elevStore._memory = 0; // the store keeps nothing, so what this module gave up shows as a request
  a.E._budget = 2 * 2 * 2 * 4 + 8; // two 2 x 2 grids and no more
  const pts = [702, 703, 704].map(x => centerOf({ x, y: 1600, z: 12 }));
  for (const p of pts.slice(0, 2)) await a.E.at(p.lat, p.lng, { zoom: 13 });
  assert.equal(a.E._stats().tiles, 2);

  assert.equal(Math.round(await a.E.at(pts[0].lat, pts[0].lng, { zoom: 13 })), 1000, 'the first one is read again');
  assert.equal(a.net.requests.length, 2, 'from the cache');
  await a.E.at(pts[2].lat, pts[2].lng, { zoom: 13 }); // room for one more has to be made
  assert.equal(a.net.requests.length, 3);
  await a.MB.elevStore.flush();
  await a.E.at(pts[0].lat, pts[0].lng, { zoom: 13 });
  assert.equal(a.net.requests.length, 3, 'the one just read is still in hand');
  await a.E.at(pts[1].lat, pts[1].lng, { zoom: 13 });
  assert.equal(a.net.requests.length, 4, 'and the one nobody had read for longest is the one that went');
});

test('the Mercator limit is where the tiles stop, to four decimal places', () => {
  const E = on().E;
  assert.ok(E.locate(85.0511, 10, 12), 'the last latitude there are tiles for');
  assert.equal(E.locate(85.0512, 10, 12), null);
  assert.equal(E.locate(85.5, 10, 12), null, 'and nowhere beyond it');
  assert.ok(E.locate(-85.0511, 10, 12));
  assert.equal(E.locate(-85.0512, 10, 12), null);
});

test('a source with a key fills it into its address, escaped', () => {
  const E = on().E;
  const src = { id: 'x', url: 'https://tiles.example/{z}/{x}/{y}.png?key={key}', key: 'a b&c' };
  assert.equal(E.url(src, 5, 1, 2), 'https://tiles.example/5/1/2.png?key=a%20b%26c');
  assert.equal(E.url({ id: 'y', url: 'https://tiles.example/{z}/{x}/{y}.png?key={key}' }, 5, 1, 2),
    'https://tiles.example/5/1/2.png?key=', 'no key, nothing in its place');
});

test('what is remembered as missing is bounded: an endless wander does not fill the memory', async () => {
  const a = on({ source: 'aws' });
  a.net.answer = () => ({ status: 404 });
  for (let i = 0; i < 2100; i++) {
    if (i % 1000 === 0) await a.tick(10 * 60 * 1000 + 1); // the fuse's window, so the wander can carry on
    await a.E.at(45, lngAt(i + 0.5, 13), { zoom: 13 });
  }
  assert.ok(a.net.requests.length > 2000, 'the wander really asked for that many');
  assert.ok(a.E._stats().absent <= 2000, a.E._stats().absent + ' remembered as missing, at most 2,000');
});

/* ---------------------------------------------------------------- the switch, the credit, the clock */

test('the credit this module put up is the one an export leaves out', () => {
  const a = on();
  a.E.init();
  assert.equal(a.E.creditNow(), a.credits.added[0], 'what is up is what it says is up');
  assert.match(a.E.creditNow(), /Mapterhorn/);
  a.E.set({ on: false });
  assert.equal(a.E.creditNow(), '', 'and nothing while it is off');
  // the export leaves that very text out of the picture's credit line: a picture has no readout to credit
  assert.match(read('js/export.js'), /const elev = MB\.elevation && MB\.elevation\.creditNow \? MB\.elevation\.creditNow\(\) : '';/);
  assert.match(read('js/export.js'), /filter\(k => a\._attributions\[k\] && k !== elev\)/);
});

test('every change of setting and the connection coming back tell the readout to look again', async () => {
  const a = on();
  a.E.init();
  const count = () => a.events.filter(e => e === 'elevation').length;
  const before = count();
  a.E.set({ source: 'aws' });
  assert.equal(count(), before + 1, 'a source change');
  a.E.set({ on: false });
  assert.equal(count(), before + 2, 'switched off');
  a.fire('online');
  assert.equal(count(), before + 3, 'and the connection coming back');
});

test('a second start does not listen for the connection twice', () => {
  const a = on();
  a.E.init();
  a.E.init();
  a.E.init();
  const before = a.events.filter(e => e === 'elevation').length;
  a.fire('online');
  assert.equal(a.events.filter(e => e === 'elevation').length, before + 1, 'one notice, however often it was started');
});

test('how long ago, not what time it is: the clock behind the seam is the monotonic one', () => {
  const src = read('js/elevation.js');
  assert.match(src, /_now: \(\) => \(typeof performance !== 'undefined' && performance\.now \? performance\.now\(\) : Date\.now\(\)\)/,
    'a clock the user cannot set back an hour');
});

test('the bitmap is let go of even where reading the canvas throws', async () => {
  const bitmap = { width: 2, height: 2, closed: false, close() { this.closed = true; } };
  const a = on({}, { createImageBitmap: async () => bitmap, readThrows: true });
  await assert.rejects(() => a.E._decodeImage({ bytes: 1 }), /tainted/, 'the bytes could not be read');
  assert.equal(bitmap.closed, true, 'and the bitmap was let go of all the same');
});

/* ---------------------------------------------------------------- nothing is left waiting */

test('a want dropped without a fetch leaves nothing to wait for: idle answers at once', async () => {
  // MB.test.elevationIdle is the only thing an end-to-end spec waits on, so a want that is given up quietly has to
  // settle it; otherwise a spec waits for ever. The one promise taken out while it was waiting is the one watched
  // here - asking again would answer for the state it is in by then, whatever became of the first.
  const watch = a => { let done = false; a.E.idle().then(() => { done = true; }); return async () => { await a.settle(); return done; }; };
  const A = centerOf({ x: 702, y: 1600, z: 12 }), B = centerOf({ x: 703, y: 1600, z: 12 });

  // the pointer moves onto a tile already in hand
  const a = on();
  await a.E.at(B.lat, B.lng, { zoom: 13 });
  a.E.read(A.lat, A.lng, 13);
  const waitedA = watch(a);
  assert.equal(await waitedA(), false, 'while it is waiting for a tile, it is not idle');
  assert.equal(a.E.read(B.lat, B.lng, 13).state, 'value');
  assert.equal(await waitedA(), true, 'the want for the other tile was dropped: the wait is over');

  // the readout hides itself
  const b = on();
  b.E.read(A.lat, A.lng, 13);
  const waitedB = watch(b);
  assert.equal(await waitedB(), false);
  b.E.pause();
  assert.equal(await waitedB(), true);

  // and the map zooms out past the floor
  const c = on();
  c.E.read(A.lat, A.lng, 13);
  const waitedC = watch(c);
  assert.equal(await waitedC(), false);
  c.E.read(A.lat, A.lng, 5);
  assert.equal(await waitedC(), true);
});

/* ---------------------------------------------------------------- a change of setting */

test('a setting written again with the same values changes nothing and calls nothing off', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  a.net.hold(mt(12, 702, 1600));
  const pending = a.E.lookup(P.lat, P.lng, { zoom: 13 });
  await a.settle();
  assert.equal(a.net.requests.length, 1);

  a.E.set({ on: true });                 // already on, and the same source
  a.E.set({ source: 'mapterhorn' });
  await a.settle();
  assert.deepEqual(a.net.aborted, [], 'a setting that did not change leaves the lookup alone');
  assert.equal(a.saves(), 0, 'and writes nothing to the device');
  a.net.release(mt(12, 702, 1600));
  assert.equal((await pending).state, 'value', 'so the lookup answers with its height');
});

test('a lookup the user called off by changing the setting says nothing, rather than claiming a failure', async () => {
  for (const change of [{ on: false }, { source: 'aws' }]) {
    const a = on();
    const P = centerOf({ x: 702, y: 1600, z: 12 });
    a.net.hold(mt(12, 702, 1600));
    const pending = a.E.lookup(P.lat, P.lng, { zoom: 13 });
    await a.settle();
    a.E.set(change);
    assert.deepEqual(plain(await pending), nope('canceled'), JSON.stringify(change) + ': called off, not failed');
    assert.equal(a.E.reasonText('canceled'), 'Elevation is not available right now', 'and no reader shows an empty text');
  }
  // the map menu says nothing at all for it: the change the user made is the answer
  assert.match(read('js/contextmenu.js'), /if \(r\.reason === 'canceled'\) return;/);
});

test('switched off, the tiles it was holding are let go of', async () => {
  const a = on();
  const pts = [702, 703, 704].map(x => centerOf({ x, y: 1600, z: 12 }));
  for (const p of pts) await a.E.at(p.lat, p.lng, { zoom: 13 });
  assert.equal(a.E._stats().tiles, 3);
  assert.ok(a.E._stats().bytes > 0);

  a.E.set({ on: false });
  assert.equal(a.E._stats().tiles, 0, 'megabytes of ground nobody is going to read');
  assert.equal(a.E._stats().bytes, 0);
});

test('only a boolean is stored for the switch, whatever it was set with', () => {
  const a = on();
  for (const value of ['false', 'no', 1, {}, 'true']) {
    a.E.set({ on: value });
    assert.equal(typeof a.MB.settings.elevation.on, 'boolean', String(value) + ' is stored as a boolean');
    assert.equal(a.MB.settings.elevation.on, false, String(value) + ' is not the switch being on');
    a.E.set({ on: true });
    assert.equal(a.MB.settings.elevation.on, true);
  }
});

/* ---------------------------------------------------------------- waiting, and not waiting */

test('a tile already in hand answers at once, not behind the other lookups', async () => {
  const a = on();
  const y = tileOf(45, 0, 12).y;
  const near = centerOf({ x: 900, y, z: 12 });
  await a.E.at(near.lat, near.lng, { zoom: 13 }); // this one is in the cache now
  for (let i = 0; i < 20; i++) a.net.hold(mt(12, i, y));
  const waiting = [];
  for (let i = 0; i < 20; i++) waiting.push(a.E.at(45, lngAt(i + 0.5, 12), { zoom: 13 }));
  await a.settle();
  assert.equal(a.net.requests.length, 7, 'six of them are fetching, fourteen are waiting their turn');

  assert.equal(Math.round(await a.E.at(near.lat, near.lng, { zoom: 13 })), 1000, 'the tile in hand answers all the same');
  for (let i = 0; i < 20; i++) a.net.release(mt(12, i, y));
  await Promise.all(waiting);
});

test('a request that stalls is given up after fifteen seconds and counts as a failure', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  a.net.hold(mt(12, 702, 1600));
  const pending = a.E.lookup(P.lat, P.lng, { zoom: 13 });
  await a.settle();
  assert.equal(a.E._stats().lookups, 1, 'it is holding a place to fetch in');

  await a.tick(14999);
  assert.deepEqual(a.net.aborted, [], 'still waiting a millisecond short of the limit');
  await a.tick(1);
  assert.deepEqual(a.net.aborted, [mt(12, 702, 1600)], 'then dropped');
  assert.deepEqual(plain(await pending), nope('failed'), 'a stall is a failure, not a quiet call-off');
  assert.equal(a.E._stats().lookups, 0, 'and the place it held is free again');

  // and it is left alone for its fifteen seconds, as any other failure is
  a.net.requests.length = 0;
  assert.equal(await a.E.at(P.lat, P.lng, { zoom: 13 }), null);
  assert.deepEqual(a.net.requests, []);
});

/* ---------------------------------------------------------------- what is remembered stays small */

test('what is remembered about tiles is all bounded: missing, failed, and how deep a square goes', async () => {
  const a = on({ source: 'aws' });
  a.net.answer = () => ({ status: 500 });
  for (let i = 0; i < 2100; i++) {
    if (i % 1000 === 0) await a.tick(10 * 60 * 1000 + 1); // the fuse's window, so the wander can carry on
    await a.E.at(45, lngAt(i + 0.5, 13), { zoom: 13 });
  }
  assert.ok(a.net.requests.length > 2000, 'the wander really asked for that many');
  assert.ok(a.E._stats().failed <= 2000, a.E._stats().failed + ' remembered as failed, at most 2,000');

  // and the depth of each square a 404 taught it: one square a step, so the fuse lets the wander go far enough to
  // reach the bound (a deeper wander spends its allowance on the walk and never gets there)
  const b = on();
  b.net.answer = u => (/\.com\/13\//.test(u) ? { status: 404 } : { status: 200, body: flat(2, 50) });
  for (let i = 0; i < 2100; i++) {
    if (i % 100 === 0) await b.tick(10 * 60 * 1000 + 1);
    const p = centerOf({ x: 2 * (1000 + i), y: 3200, z: 13 }); // one level-13 tile per zoom-12 square
    await b.E.at(p.lat, p.lng, { zoom: 14 });
  }
  assert.ok(b.E._stats().absent > 1900, b.E._stats().absent + ' tiles were found missing, so the bound is being tested');
  assert.ok(b.E._stats().caps <= 2000, b.E._stats().caps + ' squares with a known depth, at most 2,000');
});

/* ---------------------------------------------------------------- nothing of a setting that is gone */

test('a lookup waiting its turn when the source changes never asks the old service', async () => {
  const a = on();
  const y = tileOf(45, 0, 12).y;
  const urls = [];
  for (let i = 0; i < 8; i++) { urls.push(mt(12, i, y)); a.net.hold(urls[i]); }
  const all = [];
  for (let i = 0; i < 8; i++) all.push(a.E.lookup(45, lngAt(i + 0.5, 12), { zoom: 13 }));
  await a.settle();
  assert.equal(a.net.requests.length, 6, 'six in the air, two waiting their turn');

  a.E.set({ source: 'aws' });
  urls.forEach(u => a.net.release(u));
  const answers = await Promise.all(all);
  await a.settle();
  assert.equal(a.net.requests.length, 6, 'the two that were still waiting never left the device');
  assert.deepEqual([...new Set(answers.map(r => r.state))], ['none'], 'and not one of them answers with a height');
  assert.deepEqual([...new Set(answers.map(r => r.reason))], ['canceled'], 'they were called off by the change');
});

test('a tile still being decoded when it is switched off is not kept, and no height comes of it', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  let arrive;
  a.E._decodeImage = blob => new Promise(r => { arrive = () => r(blob); }); // the decode, held
  const pending = a.E.lookup(P.lat, P.lng, { zoom: 13 });
  await a.settle();
  assert.equal(a.net.requests.length, 1, 'the bytes are here and are being made sense of');

  a.E.set({ on: false });
  arrive();
  assert.deepEqual(plain(await pending), nope('canceled'), 'no height comes of it');
  await a.settle();
  assert.equal(a.E._stats().tiles, 0, 'and the tile is not kept in memory while it is off');
});

test('a change of source keeps the tiles already in hand: a tile belongs to a source, not to a moment', async () => {
  const a = on();
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  assert.equal(Math.round(await a.E.at(P.lat, P.lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 1);
  a.E.set({ source: 'aws' });
  a.E.set({ source: 'mapterhorn' });
  assert.equal(Math.round(await a.E.at(P.lat, P.lng, { zoom: 13 })), 1000);
  assert.equal(a.net.requests.length, 1, 'the tile it already had was not thrown away with the choice');
});

test('a lookup that took no place to fetch in does not give one back', async () => {
  const a = on();
  const y = tileOf(45, 0, 12).y;
  const near = centerOf({ x: 900, y, z: 12 });
  await a.E.at(near.lat, near.lng, { zoom: 13 }); // in the cache now
  for (let i = 0; i < 8; i++) a.net.hold(mt(12, i, y));
  const waiting = [];
  for (let i = 0; i < 8; i++) waiting.push(a.E.at(45, lngAt(i + 0.5, 12), { zoom: 13 }));
  await a.settle();
  assert.equal(a.net.requests.length, 7, 'the cached one, then six of the eight');

  assert.equal(Math.round(await a.E.at(near.lat, near.lng, { zoom: 13 })), 1000, 'the tile in hand answers again');
  await a.settle();
  assert.equal(a.net.requests.length, 7, 'and it left the six places as it found them');
  for (let i = 0; i < 8; i++) a.net.release(mt(12, i, y));
  await Promise.all(waiting);
});

/* ---------------------------------------------------------------- what is forgotten, and in what order */

test('what is forgotten is what was learned longest ago, never the newest', async () => {
  // AWS states its depth and never walks, so one 404 leaves one remembered tile and nothing else
  const a = on({ source: 'aws' });
  a.MB.elevStore._memory = 0; // the store keeps nothing, so what this module gave up shows as a request
  a.net.answer = () => ({ status: 404 });
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 13) });
  for (let i = 0; i < 2000; i++) {
    if (i % 1000 === 0) await a.tick(10 * 60 * 1000 + 1);
    await a.E.at(pt(i).lat, pt(i).lng, { zoom: 13 });
  }
  assert.equal(a.E._stats().absent, 2000, 'two thousand tiles are remembered as missing');
  const asked = a.net.requests.length;

  await a.E.at(pt(0).lat, pt(0).lng, { zoom: 13 });
  assert.equal(a.net.requests.length, asked, 'the first of them is still remembered, so it is not asked for again');

  await a.E.at(pt(2000).lat, pt(2000).lng, { zoom: 13 }); // one too many: something has to be forgotten
  assert.equal(a.net.requests.length, asked + 1);
  await a.E.at(pt(1999).lat, pt(1999).lng, { zoom: 13 });
  assert.equal(a.net.requests.length, asked + 1, 'what was learned last is still known');
  await a.E.at(pt(0).lat, pt(0).lng, { zoom: 13 });
  assert.equal(a.net.requests.length, asked + 2, 'and what was learned first is what went');
});

// A square is not all of one depth: here one part of it has level-13 data and another has not, so the depth first
// learned (13) is lowered later (12) - and a depth written again must not keep the place of the first writing, or it
// is forgotten while tiles of that very square are still being read.
test('a square whose depth is learned again is not the first thing forgotten', async () => {
  const a = on();
  const sq = { x: 1500, y: 1600 };
  const shallow = { x: 2 * sq.x + 1, y: 2 * sq.y + 1 }; // the level-13 tile of this square that is not there
  a.net.answer = u => {
    const [, z, x, y] = u.match(/\.com\/(\d+)\/(\d+)\/(\d+)\./).map(Number);
    if (z >= 14) return { status: 404 };                                        // nowhere goes that deep
    if (z === 13 && x === shallow.x && y === shallow.y) return { status: 404 }; // and this corner not even to 13
    return { status: 200, body: flat(2, 50) };
  };
  const at14 = (x, y) => centerOf({ x, y, z: 14 });
  const A = at14(4 * sq.x, 4 * sq.y);         // in the part that has level-13 data
  const B = at14(4 * sq.x + 2, 4 * sq.y + 2); // in the part that has not
  const C = at14(4 * sq.x + 1, 4 * sq.y);     // a third point, back in the first part
  const visit = p => a.E.at(p.lat, p.lng, { zoom: 15 });

  assert.equal(Math.round(await visit(A)), 50);  // the square is found to stop at level 13
  for (let i = 1; i <= 1999; i++) {
    if (i % 100 === 0) await a.tick(10 * 60 * 1000 + 1); // (the fuse's window: a wander this long is allowed to go on)
    await visit(at14(4 * (sq.x + i), 4 * sq.y));
  }
  assert.equal(Math.round(await visit(B)), 50);  // and here it is found to stop at level 12: written again
  await a.tick(10 * 60 * 1000 + 1);
  await visit(at14(4 * (sq.x + 2000), 4 * sq.y)); // one square too many: the depth learned longest ago is forgotten

  const before = a.net.requests.length;
  assert.equal(Math.round(await visit(C)), 50, 'a third point of that square still reads');
  assert.equal(a.net.requests.length, before, 'from the level the square is known to have, with no knock at a deeper one');
});

test('a square whose depth has been forgotten still reads: the readout and a lookup never disagree', async () => {
  const a = on();
  a.net.answer = u => (/\.com\/13\//.test(u) ? { status: 404 } : { status: 200, body: flat(2, 50) });
  const sq = { x: 1000, y: 1600 };
  const A = centerOf({ x: 2 * sq.x, y: 2 * sq.y, z: 13 });          // one level-13 tile of the first square
  const B = centerOf({ x: 2 * sq.x + 1, y: 2 * sq.y + 1, z: 13 });  // another one, in that same square
  const other = i => centerOf({ x: 2 * (sq.x + i), y: 2 * sq.y, z: 13 });

  await a.E.at(A.lat, A.lng, { zoom: 14 });
  for (let i = 1; i <= 1999; i++) {
    if (i % 100 === 0) await a.tick(10 * 60 * 1000 + 1);
    await a.E.at(other(i).lat, other(i).lng, { zoom: 14 });
  }
  await a.E.at(B.lat, B.lng, { zoom: 14 });   // back in the first square, at its other tile
  await a.tick(10 * 60 * 1000 + 1);
  await a.E.at(other(2000).lat, other(2000).lng, { zoom: 14 }); // and one square too many

  const shown = a.E.read(B.lat, B.lng, 14);
  assert.notDeepEqual(plain(shown), nope('absent'), 'the readout does not claim there is no data where a lookup finds some');
  assert.equal((await a.E.lookup(B.lat, B.lng, { zoom: 14 })).state, 'value', 'the lookup finds the height');
  await a.tick(200);
  const again = a.E.read(B.lat, B.lng, 14);
  assert.equal(again.state, 'value', 'and so does the readout: the two agree');
  assert.equal(Math.round(again.m), 50);
});

/* ---------------------------------------------------------------- what this device already has */

// Two visits on one device: everything the first had waiting is written before the second starts.
async function twoVisits(first, prepare) {
  const idb = fakeIndexedDB();
  const a = on(first, { indexedDB: idb });
  await prepare(a);
  await a.MB.elevStore.flush();
  return { idb, a, again: () => on(first, { indexedDB: idb }) };
}
const turns = async () => { for (let i = 0; i < 20; i++) await settle(); };

test('a stored tile is shown at once: no request, and no waiting out the dwell', async () => {
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  const v = await twoVisits({}, a => a.E.at(P.lat, P.lng, { zoom: 13 }));
  const b = v.again(), seen = [];
  b.MB.on('elevation', () => seen.push(plain(b.E.read(P.lat, P.lng, 13))));
  assert.deepEqual(plain(b.E.read(P.lat, P.lng, 13)), { state: 'loading' });
  await turns(); // (the clock has not moved at all)
  assert.deepEqual(seen, [{ state: 'value', m: 1000, approx: false }]);
  await b.E.idle(); // and the want is over with it
  await b.tick(5000);
  assert.deepEqual(b.net.requests, []);

  // a pointer sweeping on is not answered for the tiles it has left
  const c = v.again(), Q = centerOf({ x: 703, y: 1600, z: 12 });
  c.E.read(P.lat, P.lng, 13);
  c.E.read(Q.lat, Q.lng, 13);
  await turns();
  assert.equal(c.events.filter(e => e === 'elevation').length, 0);
  assert.equal(c.E._stats().tiles, 0, 'nor is it decoded');
  await c.tick(120);
  assert.deepEqual(c.net.requests, [mt(12, 703, 1600)], 'the tile it stopped on is not stored, so that one is asked for');
  await c.E.idle();
});

test('where the data stops is remembered from the last visit: the walk up makes no request either', async () => {
  const v = await twoVisits({}, async a => {
    a.net.answer = u => (/\.com\/1[34]\//.test(u) ? { status: 404 } : { status: 200, body: flat(2, 1000) });
    assert.equal(Math.round(await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 15 })), 1000);
    assert.equal(a.net.requests.length, 3, 'levels 14, 13 and 12');
  });
  const b = v.again();
  b.MB.on('elevation', () => b.E.read(WHITNEY.lat, WHITNEY.lng, 15)); // as the status line does
  b.E.read(WHITNEY.lat, WHITNEY.lng, 15);
  await turns();
  assert.deepEqual(plain(b.E.read(WHITNEY.lat, WHITNEY.lng, 15)), { state: 'value', m: 1000, approx: false });
  const c = v.again();
  assert.equal(Math.round(await c.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 15 })), 1000, 'and a lookup the same');
  assert.deepEqual([].concat(b.net.requests, c.net.requests), []);
});

test('the fuse holds back requests, not what is stored', async () => {
  const pt = i => ({ lat: 45, lng: lngAt(i + 0.5, 12) });
  const v = await twoVisits({}, a => a.E.at(pt(900).lat, pt(900).lng, { zoom: 13 }));
  const b = v.again();
  for (let i = 0; i < 300; i++) await b.E.at(pt(i).lat, pt(i).lng, { zoom: 13 });
  assert.equal(await b.E.at(pt(300).lat, pt(300).lng, { zoom: 13 }), null, 'the fuse is out');
  assert.deepEqual(plain(b.E.read(pt(900).lat, pt(900).lng, 13)), nope('limit'));
  await turns();
  assert.equal(b.E.read(pt(900).lat, pt(900).lng, 13).state, 'value', 'the stored tile is shown all the same');
  assert.equal(b.net.requests.length, 300);
  // and tiles that came from the store were not counted
  const c = v.again();
  for (let i = 0; i < 300; i++) await c.E.at(pt(i).lat, pt(i).lng, { zoom: 13 });
  assert.equal(c.net.requests.length, 300, 'none of those had been written yet');
  assert.equal(Math.round(await c.E.at(pt(900).lat, pt(900).lng, { zoom: 13 })), 1000);
});

test('bytes that are not a tile are not kept: the next visit asks again', async () => {
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  const v = await twoVisits({}, async a => {
    a.net.answer = () => ({ status: 200, body: image(4, () => 1000, { height: 3 }) });
    assert.equal(await a.E.at(P.lat, P.lng, { zoom: 13 }), null);
  });
  assert.equal(v.idb.stores.tiles.size, 0);
  const b = v.again();
  assert.equal(Math.round(await b.E.at(P.lat, P.lng, { zoom: 13 })), 1000);
  assert.equal(b.net.requests.length, 1);
});

test('while it is off the database is not opened, and Settings says what is stored without opening it', async () => {
  const idb = fakeIndexedDB();
  const a = app(undefined, { indexedDB: idb });
  a.E.init();
  a.E.read(WHITNEY.lat, WHITNEY.lng, 13);
  await a.E.at(WHITNEY.lat, WHITNEY.lng, { zoom: 13 });
  await a.tick(60000);
  assert.equal(idb.opens, 0);
  const src = read('js/elevation.js');
  assert.match(src, /'Stored elevation: ' \+ /);
  assert.match(src, /MB\.elevStore\.stored\(\)/);
});

test('the Clear button asks first, clears, and says what it did', async () => {
  const P = centerOf({ x: 702, y: 1600, z: 12 });
  const v = await twoVisits({}, a => a.E.at(P.lat, P.lng, { zoom: 13 }));
  const a = v.a, toasts = [], asks = [];
  let yes = false;
  a.MB.toast = t => toasts.push(t);
  a.MB.ask = async (...args) => { asks.push(args); return yes; };
  await a.E.clearStored();
  assert.equal(v.idb.stores.tiles.size, 1, 'not without a yes');
  assert.deepEqual(toasts, []);
  assert.match(asks[0][0], /Delete the elevation tiles stored on this device\?/);
  assert.deepEqual(plain(asks[0][3]), { danger: true });
  yes = true;
  await a.E.clearStored();
  assert.equal(v.idb.stores.tiles.size, 0);
  a.MB.elevStore.clear = async () => ({ done: true, kept: 4 });
  await a.E.clearStored();
  a.MB.elevStore.clear = async () => ({ done: false, kept: 0 });
  await a.E.clearStored();
  assert.deepEqual(toasts, ['Stored elevation cleared', 'Stored elevation cleared, except in offline areas', 'The stored elevation could not be deleted']);
  // the button has its icon, and names what it clears
  assert.match(read('js/elevation.js'), /id="elevClear"[^>]*aria-label="Clear stored elevation">\$\{MB\.btnInner\('trash', 'Clear'\)\}<\/button>/);
});
