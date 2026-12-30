'use strict';
// The elevation tiles kept on this device (js/elevstore.js): memory, then the database, then the service; one download
// for all who ask; what is remembered and for how long; what is given up when it grows; and going on from memory
// where the browser keeps no database. The database is a stand-in (tests/support/fakeidb.js), the clock is wound on
// here, and nothing reaches a network. tests/e2e/elevstore.spec.js does the same against a real browser's database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const fakeIndexedDB = require('./support/fakeidb');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const DAY = 24 * 3600 * 1000, MIN = 60000;
const plain = v => JSON.parse(JSON.stringify(v));
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };

// One window of the app. Several can share a database, a clock and what localStorage holds (opts.world).
function world(idb) {
  let at = 1800000000000, seq = 0;
  const timers = new Map(), saved = new Map();
  return {
    idb: idb === undefined ? fakeIndexedDB() : idb, saved,
    now: () => at,
    set: v => { at = v; },
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: at + (ms || 0) }); return seq; },
    clearTimeout: id => { timers.delete(id); },
    async tick(ms) {
      const end = at + ms;
      await settle();
      for (;;) {
        let next = null;
        timers.forEach((t, id) => { if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t }; });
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
function win(w, opts) {
  const o = opts || {};
  const net = { requests: [], aborted: [], answer: () => ({ status: 200, size: 100 }), holds: new Map() };
  net.hold = u => { let release; const p = new Promise(r => { release = r; }); net.holds.set(u, p); return () => { net.holds.delete(u); release(); }; };
  const events = [], docListeners = {};
  const MB = {
    emit: ev => events.push(ev),
    elevation: { source: id => ({ id: id || 'mapterhorn' }), url: (src, z, x, y) => src.id + ':' + z + '/' + x + '/' + y }
  };
  const document = { visibilityState: 'visible', addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); } };
  const sandbox = {
    window: { MB, indexedDB: w.idb, matchMedia: q => ({ matches: q === '(pointer: coarse)' && !!o.coarse }), innerWidth: (o.size || [])[0], innerHeight: (o.size || [])[1] },
    navigator: { deviceMemory: o.deviceMemory || 8 }, document, AbortController,
    localStorage: o.noStorage ? undefined : { getItem: k => (w.saved.has(k) ? w.saved.get(k) : null), setItem: (k, v) => w.saved.set(k, v) },
    fetch: () => { throw new Error('the module must not reach the network'); },
    setTimeout: w.setTimeout, clearTimeout: w.clearTimeout
  };
  if (o.idle) sandbox.requestIdleCallback = o.idle;
  vm.createContext(sandbox);
  vm.runInContext(read('js/elevstore.js'), sandbox, { filename: 'elevstore.js' });
  const S = MB.elevStore;
  S._now = w.now;
  S._fetch = async (url, init) => {
    net.requests.push(url);
    const gone = () => { net.aborted.push(url); return Object.assign(new Error('Aborted'), { name: 'AbortError' }); };
    if (net.holds.has(url)) await new Promise((res, rej) => { net.holds.get(url).then(res); init.signal.addEventListener('abort', () => rej(gone())); });
    const a = net.answer(url);
    if (a.error) throw a.error;
    return { status: a.status, ok: a.status >= 200 && a.status < 300, arrayBuffer: async () => new Uint8Array(a.size).fill(a.fill || 7).buffer };
  };
  return { S, MB, net, events, w, hide() { document.visibilityState = 'hidden'; (docListeners.visibilitychange || []).forEach(fn => fn()); }, docListeners };
}
const T = (a, x, opts) => a.S.get('mapterhorn', 12, x, 5, opts);
const url = x => 'mapterhorn:12/' + x + '/5';
const keyOf = x => 'mapterhorn/12/' + x + '/5';
// Everything a window has waiting is written, and it is closed: the next window starts with the database alone.
const nextVisit = async (a, opts) => { await a.S.flush(); return win(a.w, opts); };
// so many tiles of 100 bytes and a record's overhead each
const room = n => () => n * 300;

/* ---------------------------------------------------------------- where a tile comes from */

test('a tile is downloaded once, then comes from memory, and on the next visit from the database', async () => {
  const a = win(world());
  const first = await T(a, 1);
  assert.deepEqual([first.from, first.status, first.reason, first.bytes.byteLength], ['network', 200, null, 100]);
  const again = await T(a, 1);
  assert.equal(again.from, 'memory');
  assert.deepEqual(a.net.requests, [url(1)]);

  const b = await nextVisit(a);
  const kept = await T(b, 1);
  assert.deepEqual([kept.from, kept.status, kept.bytes.byteLength], ['database', 200, 100]);
  assert.deepEqual(Array.from(new Uint8Array(kept.bytes)), new Array(100).fill(7), 'the very bytes the service sent');
  assert.deepEqual(b.net.requests, [], 'and nothing was asked for');
  // a source record does as well as its id
  assert.equal((await b.S.get({ id: 'mapterhorn' }, 12, 1, 5)).from, 'memory');
  assert.equal((await b.S.get('aws', 12, 1, 5)).from, 'network', 'another source is another tile');
});

test('nothing is opened, asked for or listened to before the first tile is wanted', async () => {
  const a = win(world());
  a.w.saved.set('gengis.elevationStored', '5000');
  assert.equal(a.S.stored(), 5000, 'the size is what was last counted');
  await a.w.tick(MIN);
  assert.equal(a.w.idb.opens, 0);
  assert.deepEqual(a.net.requests, []);
  assert.deepEqual(a.docListeners, {});
  // and what it asks of the page is loading the file
  assert.match(read('index.html'), /<script src="js\/elevation\.js"><\/script>\s*<script src="js\/elevstore\.js"><\/script>/);
  assert.match(read('sw.js'), /'\.\/js\/elevstore\.js'/, 'the shell the service worker keeps');
});

test('each caller has bytes of its own: giving them away takes them from nobody else', async () => {
  const a = win(world());
  const [p, q] = await Promise.all([T(a, 1), T(a, 1)]);
  assert.notEqual(p.bytes, q.bytes);
  structuredClone(p.bytes, { transfer: [p.bytes] });
  assert.equal(p.bytes.byteLength, 0, 'given away');
  assert.equal(q.bytes.byteLength, 100);
  assert.equal((await T(a, 1)).bytes.byteLength, 100, 'and the store has its own still');
  const b = await nextVisit(a);
  assert.equal((await T(b, 1)).bytes.byteLength, 100, 'in the database too');
});

test('asked for only what the device has, it never makes a request', async () => {
  const a = win(world());
  assert.deepEqual(plain(await T(a, 1, { local: true })), { bytes: null, status: 0, reason: 'unstored', from: null });
  assert.deepEqual(a.net.requests, []);
  await T(a, 1);
  assert.equal((await T(a, 1, { local: true })).from, 'memory');
  const b = await nextVisit(a);
  assert.equal((await T(b, 1, { local: true })).from, 'database');
  // however old it is
  b.w.set(b.w.now() + 400 * DAY);
  const c = win(b.w);
  assert.equal((await T(c, 1, { local: true })).from, 'database');
  await settle();
  assert.deepEqual([].concat(b.net.requests, c.net.requests), []);
});

/* ---------------------------------------------------------------- one download for all */

test('everyone who asks for a tile at once shares one look in the database and one download', async () => {
  const a = win(world());
  const release = a.net.hold(url(1));
  const all = [T(a, 1), T(a, 1), T(a, 1)];
  await settle();
  all.push(T(a, 1)); // and one who comes while it is on its way
  await settle();
  assert.deepEqual(a.net.requests, [url(1)]);
  assert.equal(a.w.idb.transactions.filter(t => t.mode === 'readonly').length, 2, 'one look for the three, one for the late one');
  release();
  (await Promise.all(all)).forEach(r => assert.equal(r.bytes.byteLength, 100));
});

test('a caller can call it off for itself; the download stops only when nobody is left waiting', async () => {
  const a = win(world());
  const release = a.net.hold(url(1));
  const c1 = new AbortController(), c2 = new AbortController();
  const p1 = T(a, 1, { signal: c1.signal }), p2 = T(a, 1, { signal: c2.signal });
  await settle();
  c1.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.deepEqual(a.net.aborted, [], 'the other still wants it');
  release();
  assert.equal((await p2).bytes.byteLength, 100);

  const hold = a.net.hold(url(2));
  const p3 = T(a, 2, { signal: c2.signal });
  await settle();
  c2.abort();
  await assert.rejects(p3, { name: 'AbortError' });
  assert.deepEqual(a.net.aborted, [url(2)], 'nobody wants this one');
  const fresh = T(a, 2);
  await settle();
  hold();
  assert.equal((await fresh).from, 'network', 'a download called off is not the answer to the next asking');

  // already called off, or called off while the database is being looked in: nothing is asked for
  const n = a.net.requests.length;
  await assert.rejects(T(a, 3, { signal: c1.signal }), { name: 'AbortError' });
  const c4 = new AbortController(), p4 = T(a, 3, { signal: c4.signal });
  c4.abort();
  await assert.rejects(p4, { name: 'AbortError' });
  await settle();
  assert.equal(a.net.requests.length, n);
});

test('the budget is asked once for each download, never for a tile that is here', async () => {
  const a = win(world());
  let asked = 0, left = 1;
  const budget = { take: () => { asked++; return left-- > 0; } };
  const release = a.net.hold(url(1));
  const two = [T(a, 1, { budget }), T(a, 1, { budget })];
  await settle();
  release();
  await Promise.all(two);
  assert.equal(asked, 1, 'joining a download is free');
  await T(a, 1, { budget });
  const b = await nextVisit(a);
  assert.equal((await T(b, 1, { budget })).from, 'database');
  assert.equal(asked, 1);
  assert.deepEqual(plain(await T(b, 2, { budget })), { bytes: null, status: 0, reason: 'limit', from: null });
  assert.deepEqual(b.net.requests, []);

  // with no budget of its own a caller has the store's: 1,500 in ten minutes
  const c = win(world(null));
  for (let i = 0; i < 1500; i++) assert.equal((await T(c, i)).from, 'network');
  assert.equal((await T(c, 1500)).reason, 'limit');
  await c.w.tick(10 * MIN + 1);
  assert.equal((await T(c, 1500)).from, 'network');
});

test('a download that was called off counts for nothing, and a large window has more of them', async () => {
  const a = win(world(null));
  for (let i = 0; i < 1499; i++) await T(a, i);
  for (let i = 0; i < 5; i++) {
    a.net.holds.set(url(5000 + i), new Promise(() => {}));
    const off = new AbortController(), p = T(a, 5000 + i, { signal: off.signal });
    await settle();
    off.abort();
    await assert.rejects(p);
  }
  assert.equal(a.net.aborted.length, 5);
  assert.equal((await T(a, 6000)).from, 'network', 'the last one there is');
  assert.equal((await T(a, 6001)).reason, 'limit');

  // forty screens of tiles, and never more than 4,000 of a free service
  const most = async (w, h) => { const b = win(world(null), { size: [w, h] }); let n = 0; while (n < 5000 && (await T(b, n)).from === 'network') n++; return n; };
  assert.equal(await most(1280, 800), 1500);
  assert.equal(await most(5120, 1440), 3200);
  assert.equal(await most(7680, 4320), 4000);
});

test('a kept tile that is due to be fetched again says so to a caller that only wants what is here', async () => {
  const w = world();
  const a = win(w);
  await T(a, 1);
  assert.equal('old' in (await T(a, 1, { local: true })), false);
  const b = await nextVisit(a);
  await w.tick(91 * 24 * 60 * MIN);
  assert.equal((await T(b, 1, { local: true })).old, true);
  assert.deepEqual(b.net.requests, []);
});

/* ---------------------------------------------------------------- what is remembered, and for how long */

test('a tile the service does not have is remembered for thirty days, then asked for again', async () => {
  const a = win(world());
  a.net.answer = () => ({ status: 404 });
  assert.deepEqual(plain(await T(a, 1)), { bytes: null, status: 404, reason: 'absent', from: 'network' });
  assert.equal((await T(a, 1)).from, 'memory');
  a.w.set(a.w.now() + 29 * DAY);
  const b = await nextVisit(a);
  assert.deepEqual(plain(await T(b, 1)), { bytes: null, status: 404, reason: 'absent', from: 'database' });
  assert.deepEqual(b.net.requests, []);
  b.w.set(b.w.now() + 2 * DAY);
  assert.equal((await T(b, 1)).from, 'network', 'the data may have grown since');
  assert.equal((await T(b, 1)).bytes.byteLength, 100);
});

test('no connection, a server error, an empty answer and a stalled request are failures, and none is remembered', async () => {
  const answers = [{ error: new TypeError('Failed to fetch') }, { status: 500 }, { status: 503 }, { status: 504 }, { status: 403 }, { status: 429 }, { status: 200, size: 0 }];
  for (const answer of answers) {
    const a = win(world());
    a.net.answer = () => answer;
    const r = await T(a, 1);
    assert.deepEqual([r.bytes, r.reason, r.from], [null, 'failed', null], JSON.stringify(answer));
    assert.equal(r.status, answer.status || 0);
    const b = await nextVisit(a);
    assert.equal(b.w.idb.stores.info.size, 0, 'nothing of it is kept');
    assert.equal((await T(b, 1)).from, 'network', 'and it is asked for again');
  }
  const c = win(world());
  c.net.hold(url(1));
  const slow = T(c, 1);
  await c.w.tick(14999);
  assert.deepEqual(c.net.aborted, []);
  await c.w.tick(1);
  assert.equal((await slow).reason, 'failed', 'given up after fifteen seconds');
});

test('after ninety days the kept tile is shown at once and fetched again behind it, once a visit', async () => {
  const a = win(world());
  await T(a, 1);
  a.w.set(a.w.now() + 91 * DAY);
  const b = await nextVisit(a);
  const release = b.net.hold(url(1));
  b.net.answer = () => ({ status: 200, size: 120, fill: 9 });
  const r = await T(b, 1);
  assert.deepEqual([r.from, r.bytes.byteLength], ['database', 100], 'not kept waiting for the new one');
  await T(b, 1);
  assert.deepEqual(b.net.requests, [url(1)]);
  release();
  await settle();
  assert.equal((await T(b, 1)).bytes.byteLength, 120, 'the new one, once it is here');
  const c = await nextVisit(b);
  assert.equal((await T(c, 1)).bytes.byteLength, 120);
  assert.deepEqual(c.net.requests, []);

  // whatever goes wrong with the new one, the old one stays
  for (const answer of [{ status: 500 }, { status: 404 }, { error: new TypeError('Failed to fetch') }]) {
    const d = win(world());
    await T(d, 1);
    d.w.set(d.w.now() + 91 * DAY);
    const e = await nextVisit(d);
    e.net.answer = () => answer;
    await T(e, 1);
    await settle();
    assert.equal((await T(e, 1)).bytes.byteLength, 100);
    assert.equal(e.net.requests.length, 1, 'and it is not asked for over and over');
    const f = await nextVisit(e);
    assert.equal((await T(f, 1)).bytes.byteLength, 100, JSON.stringify(answer));
  }
});

test('a tile that turns out not to be a picture is dropped, and downloaded again when it is next wanted', async () => {
  const a = win(world());
  await T(a, 1);
  await T(a, 2);
  a.S.drop('mapterhorn', 12, 1, 5); // before it was ever written
  const b = await nextVisit(a);
  assert.deepEqual(Array.from(b.w.idb.stores.tiles.keys()), [keyOf(2)]);
  await T(b, 2);
  await b.S.drop({ id: 'mapterhorn' }, 12, 2, 5);
  assert.equal(b.w.idb.stores.tiles.size, 0);
  assert.equal((await T(b, 2)).from, 'network');
});

/* ---------------------------------------------------------------- writing */

test('a burst of tiles is written afterwards, in idle moments, a megabyte at a time', async () => {
  const idle = [];
  const a = win(world(), { idle: fn => idle.push(fn) });
  a.net.answer = () => ({ status: 200, size: 300 * 1024 });
  for (let i = 0; i < 10; i++) await T(a, i);
  const writes = () => a.w.idb.transactions.filter(t => t.mode === 'readwrite');
  assert.equal(writes().length, 0, 'nothing is written while they arrive');
  await a.w.tick(5000);
  assert.equal(writes().length, 0, 'nor before the browser says it has a moment');
  let moments = 0;
  while (idle.length) { idle.shift()(); moments++; await a.w.tick(400); }
  assert.deepEqual(writes().map(t => t.puts / 2), [3, 3, 3, 1], 'three tiles a moment, not ten at once');
  assert.ok(moments >= 4);
  assert.equal(a.w.idb.stores.tiles.size, 10);
});

test('a page being put away writes what is waiting at once', async () => {
  const a = win(world(), { idle: () => {} });
  a.net.answer = () => ({ status: 200, size: 800 * 1024 });
  for (let i = 0; i < 4; i++) await T(a, i);
  a.hide();
  await settle();
  assert.equal(a.w.idb.stores.tiles.size, 4);
});

// The page goes in the very turn it is put away: only what has been committed by hand by then is kept.
const leave = async a => { a.hide(); for (let i = 0; i < 20; i++) await null; a.w.idb.leave(); await settle(); };

test('what a page put away writes is kept although the page is gone at once', async () => {
  const a = win(world(), { idle: () => {} });
  await T(a, 0);
  await a.S.flush(); // (the database is open)
  const byHand = mode => a.w.idb.transactions.filter(t => t.mode === mode).map(t => t.committed);
  assert.deepEqual(byHand('readwrite'), [true], 'a write is committed by hand while the page is shown too');
  assert.ok(byHand('readonly').every(c => !c), 'and there is nothing to commit in a look');
  for (let i = 1; i < 4; i++) await T(a, i);
  await leave(a);
  assert.equal(a.w.idb.stores.tiles.size, 4);
  const b = win(a.w);
  assert.equal((await T(b, 3)).from, 'database');
});

test('a page put away while it is writing: that write is kept, and so is what waited behind it', async () => {
  const idle = [];
  const a = win(world(), { idle: fn => idle.push(fn) });
  await T(a, 0);
  await a.S.flush();
  a.net.answer = () => ({ status: 200, size: 800 * 1024 });
  for (let i = 1; i < 5; i++) await T(a, i);
  await a.w.tick(400);
  idle.splice(0).forEach(fn => fn()); // the first megabyte
  for (let i = 0; i < 20; i++) await null;
  await new Promise(r => setImmediate(r)); // (the turn it was made in is over)
  assert.equal(a.S._stats().queued, 3, 'a write is under way');
  await leave(a);
  assert.equal(a.w.idb.stores.tiles.size, 5);
  await a.S.flush();
  assert.equal(a.S._stats().queued, 0);
  assert.equal(a.S.stored(), 4 * (800 * 1024 + 200) + 300, 'and each is counted once');
});

test('a page put away: when a tile was used is written before the commit, and the new tiles do not wait for it', async () => {
  const w = world(), a = win(w, { idle: () => {} });
  await T(a, 1);
  const b = await nextVisit(a, { idle: () => {} });
  const used = () => w.idb.stores.info.get(keyOf(1)).used, first = used();
  await w.tick(2 * DAY);
  await T(b, 1);
  await T(b, 2);
  b.hide();
  await settle();
  assert.equal(used(), first + 2 * DAY, 'the write that follows a look was not cut off');
  assert.ok(w.idb.transactions.slice(-2).every(t => t.committed));

  const c = win(w, { idle: () => {} });
  await w.tick(2 * DAY);
  await T(c, 1);
  await T(c, 3);
  await leave(c);
  assert.ok(w.idb.stores.tiles.has(keyOf(3)), 'the tile is kept');
  assert.equal(used(), first + 2 * DAY, 'only the time of use went with the page');
});

test('a page put away while it writes tiles and times of use: the tiles did not wait for the times', async () => {
  const w = world(), a = win(w, { idle: () => {} });
  await T(a, 1);
  await a.S.flush();
  const idle = [], b = win(w, { idle: fn => idle.push(fn) });
  await w.tick(2 * DAY);
  await T(b, 1); // from the database: only its time of use is to be written
  await T(b, 2);
  await w.tick(400);
  idle.splice(0).forEach(fn => fn());
  for (let i = 0; i < 20; i++) await null;
  assert.equal(b.S._stats().queued, 0, 'both are being written');
  w.idb.leave();
  await settle();
  assert.ok(w.idb.stores.tiles.has(keyOf(2)));
});

test('a browser that cannot be told to commit goes on as before', async () => {
  const a = win(world(fakeIndexedDB({ byHand: false })), { idle: () => {} });
  for (let i = 0; i < 4; i++) await T(a, i);
  a.hide();
  await settle();
  assert.equal(a.w.idb.stores.tiles.size, 4);
  assert.ok(a.w.idb.transactions.every(t => !t.committed));
});

test('when a tile was used is written at most once a day', async () => {
  const a = win(world());
  await T(a, 1);
  const b = await nextVisit(a);
  const used = () => b.w.idb.stores.info.get(keyOf(1)).used, first = used();
  b.w.idb.transactions.length = 0;
  for (let i = 0; i < 20; i++) { await T(b, 1); await b.w.tick(1000); }
  assert.equal(b.w.idb.transactions.filter(t => t.mode === 'readwrite').length, 0);
  await b.w.tick(DAY);
  await T(b, 1);
  await T(b, 1);
  await b.S.flush();
  assert.ok(used() >= first + DAY);
  assert.equal(b.w.idb.transactions.filter(t => t.mode === 'readwrite').length, 1);
  assert.equal(b.w.idb.stores.tiles.get(keyOf(1)).byteLength, 100, 'the tile itself is left alone');
});

/* ---------------------------------------------------------------- how much is kept */

test('past the limit the tiles used longest ago go, down to nine tenths of it', async () => {
  const w = world();
  let a = win(w);
  a.S.limit = room(10);
  for (let i = 0; i < 10; i++) { await T(a, i); await w.tick(MIN); }
  await a.S.flush();
  assert.equal(w.idb.stores.tiles.size, 10, 'as many as fit');
  await w.tick(DAY);
  a = win(w);
  a.S.limit = room(10);
  await T(a, 0); // the oldest, used again today
  await T(a, 50);
  await a.S.flush();
  assert.deepEqual(Array.from(w.idb.stores.tiles.keys()).sort(), [0, 3, 4, 5, 6, 7, 8, 9, 50].map(keyOf).sort(), 'the two unused for longest went');
  assert.equal(w.idb.stores.info.size, 9, 'and nothing is left behind of them');
  assert.equal(a.S.stored(), 9 * 300);
  assert.equal(w.saved.get('gengis.elevationStored'), String(9 * 300));

  assert.equal(win(world()).S.limit(), 250 * 1024 * 1024);
  assert.equal(win(world(), { coarse: true }).S.limit(), 100 * 1024 * 1024, 'a phone keeps less');
  assert.equal(win(world(), { deviceMemory: 4 }).S.limit(), 100 * 1024 * 1024);
});

test('a tile an offline area holds is neither trimmed nor cleared, and does not use up the room of the others', async () => {
  const a = win(world());
  a.S.limit = room(4);
  const asked = [];
  a.S.isPinned = (src, z, x, y) => { asked.push([src, z, x, y]); return x < 6; };
  for (let i = 0; i < 9; i++) { await T(a, i); await a.w.tick(MIN); }
  await a.S.flush();
  assert.equal(a.w.idb.stores.tiles.size, 9, 'six pinned, three others: under the limit of four');
  for (let i = 9; i < 11; i++) { await T(a, i); await a.w.tick(MIN); }
  await a.S.flush();
  assert.deepEqual(Array.from(a.w.idb.stores.tiles.keys()), [0, 1, 2, 3, 4, 5, 8, 9, 10].map(keyOf));
  assert.deepEqual(asked[0], ['mapterhorn', 12, 0, 5]);
  assert.deepEqual(plain(await a.S.clear()), { done: true, kept: 6 });
  assert.deepEqual(Array.from(a.w.idb.stores.tiles.keys()), [0, 1, 2, 3, 4, 5].map(keyOf));
  assert.equal(a.S.stored(), 6 * 300);
  // an answer that cannot be had keeps the tile
  a.S.isPinned = () => { throw new Error('not ready'); };
  assert.equal((await a.S.clear()).kept, 6);
  // and today nothing is pinned
  assert.equal(win(world()).S.isPinned('mapterhorn', 12, 0, 5), false);
});

test('missing tiles whose thirty days are over are cleared out in passing', async () => {
  const a = win(world());
  a.net.answer = () => ({ status: 404 });
  for (let i = 0; i < 5; i++) await T(a, i);
  a.w.set(a.w.now() + 31 * DAY);
  const b = await nextVisit(a);
  await T(b, 77);
  await b.S.flush();
  await b.w.tick(MIN);
  assert.deepEqual(Array.from(b.w.idb.stores.info.keys()), [keyOf(77)]);
});

test('a browser with no room left: trimmed once and tried again, then the store goes on without writing', async () => {
  const w = world();
  const a = win(w);
  for (let i = 0; i < 20; i++) { await T(a, i); await w.tick(MIN); }
  await a.S.flush();
  w.idb.quota = 2000;
  await T(a, 30);
  await a.S.flush();
  assert.ok(w.idb.stores.tiles.has(keyOf(30)), 'room was made for it');
  assert.ok(!w.idb.stores.tiles.has(keyOf(0)) && w.idb.stores.tiles.has(keyOf(19)), 'at the cost of the oldest');
  assert.equal(a.S._stats().full, false);

  w.idb.quota = 0; // nothing fits any more
  await T(a, 31);
  await a.S.flush();
  assert.equal(a.S._stats().full, true);
  const writes = w.idb.transactions.length;
  assert.equal((await T(a, 32)).from, 'network');
  assert.equal((await T(a, 32)).from, 'memory', 'the ground is still shown');
  await a.S.flush();
  await w.tick(MIN);
  assert.equal(w.idb.transactions.slice(writes).filter(t => t.puts).length, 0, 'no more knocking');
  assert.equal((await T(a, 19)).status, 200, 'and what is stored is still read');
  // clearing makes room, so it is tried again
  w.idb.quota = Infinity;
  await a.S.clear();
  await T(a, 33);
  await a.S.flush();
  assert.ok(w.idb.stores.tiles.has(keyOf(33)));
});

test('the memory it holds is bounded too', async () => {
  const a = win(world(null));
  a.S._memory = 3 * 300;
  for (let i = 0; i < 5; i++) await T(a, i);
  assert.equal(a.S._stats().memory, 3);
  await a.S.flush(); // (what waits to be written would answer as well)
  assert.equal((await T(a, 2)).from, 'memory');
  await T(a, 9);
  assert.equal((await T(a, 2)).from, 'memory', 'the one just used stays');
  assert.equal((await T(a, 3)).from, 'network');
  assert.ok(win(world(), { deviceMemory: 4 }).S._memory < win(world()).S._memory);
});

/* ---------------------------------------------------------------- a database that cannot be had */

test('without a database the tiles come from memory, and nothing waits for ever', async () => {
  for (const [what, idb] of [['none at all', null], ['one that throws', fakeIndexedDB({ refuse: 'throw' })], ['one that fails to open', fakeIndexedDB({ refuse: 'error' })]]) {
    const a = win(world(idb));
    assert.equal((await T(a, 1)).from, 'network', what);
    assert.equal((await T(a, 1)).from, 'memory', what);
    await a.S.flush();
    assert.equal(a.S._stats().queued, 0, what + ': nothing piles up');
    assert.equal(a.S.stored(), 0);
    assert.equal((await a.S.clear()).done, true, what + ': there is nothing to delete');
  }
  // one that never answers (another window holds it, or the browser is stuck)
  const b = win(world(fakeIndexedDB({ refuse: 'silent' })));
  const p = T(b, 1);
  await b.w.tick(1999);
  assert.deepEqual(b.net.requests, []);
  await b.w.tick(1);
  assert.equal((await p).from, 'network', 'after two seconds it goes on without it');
  assert.equal((await T(b, 2)).from, 'network', 'and the next tile does not wait at all');
  assert.equal(b.w.idb.opens, 1);
  // once it can be had, it is used again
  b.w.idb.refuse = null;
  await b.w.tick(30000);
  await T(b, 3);
  await b.S.flush();
  assert.ok(b.w.idb.stores.tiles.has(keyOf(3)));
  // no localStorage either: the size is known for this visit
  const c = win(world(), { noStorage: true });
  assert.equal(c.S.stored(), 0);
  await T(c, 1);
  await c.S.flush();
  assert.equal(c.S.stored(), 300);
});

test('a database another window needs, or the browser throws away, is let go of and opened again', async () => {
  const a = win(world());
  await T(a, 1);
  await a.S.flush();
  a.w.idb.upgrade();
  assert.equal(a.w.idb.handles[0].closed, true, 'let go of at once, so the other window is not kept waiting');
  assert.equal((await T(a, 2)).from, 'network');
  assert.equal(a.w.idb.opens, 1, 'and not taken straight back');
  await a.w.tick(30000);
  await T(a, 3);
  await a.S.flush();
  assert.equal(a.w.idb.opens, 2);

  a.w.idb.vanish();
  assert.equal((await T(a, 1)).from, 'memory');
  assert.equal((await T(a, 4)).from, 'network');
  await a.S.flush();
  assert.ok(a.w.idb.stores.tiles.has(keyOf(4)), 'a new one, and it is written to');

  // closed without a word: the transaction itself is what fails
  a.w.idb.handles.forEach(d => { d.closed = true; });
  assert.equal((await T(a, 5)).from, 'network');
  assert.equal((await T(a, 6)).from, 'network');
  await a.S.flush();
  assert.ok(a.w.idb.stores.tiles.has(keyOf(6)));
});

test('several windows share what is stored, and the count is put right now and then', async () => {
  const w = world(), a = win(w), b = win(w);
  await T(a, 1);
  await a.S.flush();
  assert.equal((await T(b, 1)).from, 'database', 'what one window fetched the other has');
  b.S.limit = room(20);
  await b.S.flush();
  await w.tick(MIN);
  for (let i = 2; i < 6; i++) await T(a, i); // the other window goes on
  await a.S.flush();
  assert.equal(b.S.stored(), 300, 'this window has not looked since');
  await T(b, 9); await T(b, 10);
  await b.S.flush();
  assert.equal(b.S.stored(), 7 * 300, 'it counts again after writing a twentieth of the limit');
  // cleared in one window: the other only loses what it has not in hand
  await a.S.clear();
  assert.equal(w.idb.stores.tiles.size, 0);
  assert.equal((await T(b, 9)).from, 'memory');
});

/* ---------------------------------------------------------------- clearing */

test('clearing empties the database, the memory and what was waiting, and says how it went', async () => {
  const a = win(world());
  await T(a, 1);
  await a.S.flush();
  await T(a, 2); // waiting to be written
  a.events.length = 0;
  assert.deepEqual(plain(await a.S.clear()), { done: true, kept: 0 });
  assert.deepEqual(a.events, ['elevstore'], 'whoever shows the size is told');
  await a.w.tick(MIN);
  assert.equal(a.w.idb.stores.tiles.size + a.w.idb.stores.info.size, 0, 'and the one that was waiting does not come back');
  assert.equal(a.S.stored(), 0);
  assert.equal(a.w.saved.get('gengis.elevationStored'), '0');
  assert.equal((await T(a, 1)).from, 'network');

  // a database that cannot be opened holds what it held: not done
  await a.S.flush();
  const b = win(a.w);
  a.w.idb.refuse = 'error';
  assert.deepEqual(plain(await b.S.clear()), { done: false, kept: 0 });
  a.w.idb.refuse = null;
  assert.deepEqual(plain(await b.S.clear()), { done: true, kept: 0 }, 'the user asking again is not made to wait');
});

test('no address and no error text leaves the module: nothing is logged or shown', () => {
  assert.doesNotMatch(read('js/elevstore.js'), /console\.|toast/);
});
