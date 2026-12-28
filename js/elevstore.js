/* GenGIS - the elevation tiles this device keeps, for everything that reads the height of the ground.
 *
 * One store for the readout (js/elevation.js), relief, 3D terrain and offline areas, so no tile is downloaded twice:
 * get() looks in memory, then in the database, then asks the service. What comes back are the tile's own bytes, not
 * decoded. A tile the service says it does not have (404) is remembered too; a failure never is.
 *
 * Nothing here runs until the first get(): no request, no database, no listener. Where the database cannot be used
 * (private browsing, blocked, replaced by a newer version, thrown away by the browser) the store goes on from memory.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const DB_NAME = 'gengis-elevation';
  const SIZE_KEY = 'gengis.elevationStored'; // what the database held when last counted: Settings shows it unopened
  const MEG = 1024 * 1024, DAY = 24 * 3600 * 1000;
  const KEEP = 90 * DAY;          // an older tile is still shown, and fetched again in the background
  const KEEP_MISSING = 30 * DAY;  // a 404 is believed this long
  const TRIM_TO = 0.9;            // trimmed to this share of the limit, so that not every tile after it trims again
  const OVERHEAD = 200;           // bytes a record costs beside its tile: what a remembered 404 counts as
  const REQUEST_TIMEOUT = 15000;  // ms a download may stall before it counts as failed
  const DB_WAIT = 2000;           // ms to wait for the database before going on without it
  const DB_RETRY = 30000;         // ms before a database that could not be opened is tried again
  const GATHER = 400;             // ms tiles are gathered before they are written, then in an idle moment
  const BATCH = MEG;              // bytes written at a time: copying them out is work the map would wait for
  const QUEUE_MAX = 200;          // tiles waiting to be written; past that the oldest are not kept
  // Downloads in ten minutes for a caller with no budget of its own: forty new screens' worth, a screen being the tiles
  // relief takes to cover the window at the zoom where they are smallest. The service is free: never beyond ASKS_MOST.
  const ASKS = 1500, ASKS_MOST = 4000, ASKS_WINDOW = 600000;
  const across = px => Math.ceil((px || 0) / 362) + 1;
  const asksNow = () => Math.min(ASKS_MOST, Math.max(ASKS, 40 * across(window.innerWidth) * across(window.innerHeight)));

  const mem = new Map();        // key -> record, in use order (the first is the least recently used)
  const queue = new Map();      // key -> record waiting to be written
  const touched = new Map();    // key -> when it was used, waiting to be written
  const looks = new Map();      // key -> promise of a record from the database (one look for all who ask)
  const downloads = new Map();  // key -> { promise, ctrl, users, keep } (one download for all who ask)
  const tried = new Set();      // old tiles already fetched again in this visit
  let memBytes = 0;
  let conn = null, opening = null, retryAt = 0, listening = false;
  let total = null, loose = 0, since = 0; // bytes stored (null: not counted yet), those an area does not hold, written since the count
  let gathering = null, writing = null, full = false; // full: the browser has no room for more, so nothing is written

  const later = fn => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => fn(), { timeout: 3000 }) : setTimeout(fn, 200));
  const weight = r => (r.size || 0) + OVERHEAD;
  // Older than that - or from the future, by a clock that has since been put right.
  const older = (rec, ms) => { const age = S._now() - rec.fetched; return age > ms || age < -DAY; };
  const abortError = () => { const e = new Error('Aborted'); e.name = 'AbortError'; return e; };
  // Whether an offline area holds this tile. A question that cannot be answered keeps it.
  function held(key) {
    const [src, z, x, y] = key.split('/');
    try { return !!S.isPinned(src, +z, +x, +y); } catch (e) { return true; }
  }

  /* ----- the database ----- */
  // "info" holds what is known about each tile and "tiles" its bytes: counting and trimming then never load a tile.
  function db() {
    if (conn) return Promise.resolve(conn);
    if (opening) return opening;
    if (S._now() < retryAt) return Promise.resolve(null);
    opening = new Promise(res => {
      let r = null, timer = null;
      const answer = d => {
        clearTimeout(timer);
        if (!d) retryAt = S._now() + DB_RETRY;
        opening = null;
        res(d);
      };
      try { r = window.indexedDB && window.indexedDB.open(DB_NAME, 1); } catch (e) { r = null; }
      if (!r) { answer(null); return; }
      timer = setTimeout(() => answer(null), DB_WAIT); // blocked by another window, or simply never answering
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('info')) d.createObjectStore('info', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('tiles')) d.createObjectStore('tiles');
      };
      r.onsuccess = () => {
        const d = conn = r.result; // (even one that comes too late for this caller serves the next)
        // Another window needs it out of the way, or the browser has thrown it away: let go, and open it again later.
        d.onversionchange = () => { d.close(); lost(d, DB_RETRY); };
        d.onclose = () => lost(d, 0);
        later(() => count().catch(() => {}));
        answer(d);
      };
      r.onerror = e => { if (e && e.preventDefault) e.preventDefault(); answer(null); };
    });
    return opening;
  }
  function lost(d, wait) {
    if (conn !== d) return;
    conn = null;
    retryAt = wait ? S._now() + wait : 0;
  }

  // fn(info, tiles, after) in one transaction; resolves once it has committed, with what fn's request answered.
  // A page may be gone before the browser commits what it wrote by itself, and all of it with the page. So a write is
  // committed by hand as soon as everything in it has been asked for, whether the page is shown or not: once the page
  // is put away it is too late, as a transaction takes that only in the turn it is made in and in its own answers.
  // A write that waits for an answer is made in after(request, answer => ...): the transaction is kept open for it.
  function run(d, mode, fn) {
    return new Promise((res, rej) => {
      let t, asking = 1;
      const asked = () => { if (!--asking && t.commit) try { t.commit(); } catch (e) { /* the browser commits it, later */ } };
      const after = (q, then) => { asking++; q.onsuccess = () => { then(q.result); asked(); }; };
      try { t = d.transaction(['info', 'tiles'], mode, { durability: 'relaxed' }); } catch (e) { lost(d, 0); rej(e); return; }
      let out, failed = null;
      t.oncomplete = () => res(out && out.result);
      t.onabort = () => rej(t.error || failed || new Error('the database gave up'));
      t.onerror = e => { failed = (e && e.target && e.target.error) || failed; };
      try { out = fn(t.objectStore('info'), t.objectStore('tiles'), after); if (mode === 'readwrite') asked(); } catch (e) { failed = e; try { t.abort(); } catch (x) { rej(e); } }
    });
  }
  const infos = d => run(d, 'readonly', info => info.getAll());

  // A record from the database, or null. It never fails and never keeps a caller waiting: without an answer in time
  // the tile is asked for as if it had not been stored.
  function look(key) {
    if (looks.has(key)) return looks.get(key);
    const p = db().then(d => d && new Promise(res => {
      const timer = setTimeout(() => res(null), DB_WAIT);
      const answer = r => { clearTimeout(timer); res(r); };
      let info, tile;
      run(d, 'readonly', (i, t) => { info = i.get(key); tile = t.get(key); }).then(() => {
        const r = info.result, bytes = tile.result || null;
        if (!r || (r.status !== 404 && !(bytes && bytes.byteLength === r.size))) answer(null);
        else answer(Object.assign({}, r, { bytes: r.status === 404 ? null : bytes }));
      }, () => answer(null));
    })).catch(() => null).then(r => { looks.delete(key); return r || null; });
    looks.set(key, p);
    return p;
  }

  /* ----- memory ----- */
  function memGet(key) {
    const r = mem.get(key);
    if (r) { mem.delete(key); mem.set(key, r); }
    return r || queue.get(key) || null; // (one that waits to be written is in hand all the same)
  }
  function memDrop(key) {
    const r = mem.get(key);
    if (r) { memBytes -= weight(r); mem.delete(key); }
  }
  function memPut(rec) {
    memDrop(rec.key);
    mem.set(rec.key, rec);
    memBytes += weight(rec);
    for (const k of mem.keys()) { if (memBytes <= S._memory) break; memDrop(k); }
  }

  /* ----- writing, when the map has nothing better to do ----- */
  function wake() {
    if (gathering || writing || !(queue.size || touched.size)) return;
    gathering = setTimeout(() => later(() => { gathering = null; write(BATCH); }), GATHER);
  }
  // When it was last used, to the day: enough to know what to trim, and not a write for every look.
  function touch(rec) {
    const now = S._now();
    if (Math.abs(now - rec.used) < DAY) return;
    rec.used = now;
    if (!queue.has(rec.key)) touched.set(rec.key, now);
    wake();
  }
  // Writes up to that many bytes of what waits, and sees to the rest later. now: beside a write that is under way.
  function write(most, now) {
    if (writing && !now) return writing;
    if (!(queue.size || touched.size)) return writing || Promise.resolve();
    const p = writing = Promise.all([writing, batch(most).catch(() => {})]).then(() => {
      if (writing === p) { writing = null; wake(); }
    });
    return p;
  }
  async function batch(most) {
    const d = await db();
    if (!d) { queue.clear(); touched.clear(); return; } // (memory still has the newest of them)
    if (full) queue.clear();
    const recs = [], used = Array.from(touched);
    let size = 0;
    for (const [key, rec] of queue) {
      if (recs.length && size + rec.size > most) break;
      recs.push(rec); size += rec.size;
      queue.delete(key);
    }
    touched.clear();
    if (!recs.length && !used.length) return;
    const put = () => run(d, 'readwrite', (info, tiles) => {
      for (const r of recs) {
        info.put({ key: r.key, status: r.status, size: r.size, fetched: r.fetched, used: r.used });
        if (r.bytes) tiles.put(r.bytes, r.key); else tiles.delete(r.key);
      }
    });
    // The times of use need answers first: written apart, so that the tiles do not wait for them.
    const note = () => run(d, 'readwrite', (info, tiles, after) => {
      for (const [key, at] of used) { // a tile trimmed in the meantime stays gone
        after(info.get(key), r => { if (r) info.put(Object.assign(r, { used: at })); });
      }
    }).catch(() => {}); // (then it counts as used when it was before)
    try {
      const kept = recs.length ? put() : null, noted = used.length ? note() : null; // both asked for in this turn
      await kept;
      await noted;
    } catch (e) {
      if (!e || e.name !== 'QuotaExceededError') throw e; // (these tiles are not kept; the next ones are tried again)
      await count(true); // no room: give up what was used longest ago, once
      try { await put(); } catch (x) { full = true; return; } // and then go on without storing
    }
    if (total == null) return; // not counted yet: the count will find them
    const added = recs.reduce((n, r) => n + weight(r), 0);
    total += added; loose += added; since += added;
    if (loose > S.limit() || since > S.limit() / 20) await count(); // other windows write here too: count again now and then
    else counted();
  }

  // What is stored, read afresh; past the limit (or with none of it left: cut) the least recently used go. Tiles an
  // offline area holds are neither counted against the limit nor given up.
  async function count(cut) {
    const d = await db();
    if (!d) return;
    const list = await infos(d), gone = [], free = [];
    let sum = 0, spare = 0;
    for (const r of list) {
      const pinned = held(r.key);
      if (r.status === 404 && !pinned && older(r, KEEP_MISSING)) { gone.push(r.key); continue; }
      sum += weight(r);
      if (!pinned) { spare += weight(r); free.push(r); }
    }
    const most = cut ? Math.min(S.limit(), spare) : S.limit();
    if (cut || spare > most) {
      free.sort((a, b) => a.used - b.used);
      for (const r of free) {
        if (spare <= most * TRIM_TO) break;
        spare -= weight(r); sum -= weight(r);
        gone.push(r.key);
      }
    }
    if (gone.length) await run(d, 'readwrite', (info, tiles) => { for (const k of gone) { info.delete(k); tiles.delete(k); } });
    total = sum; loose = spare; since = 0;
    counted();
  }
  function counted() {
    try { localStorage.setItem(SIZE_KEY, String(total)); } catch (e) { /* shown for this visit only */ }
    MB.emit('elevstore');
  }

  /* ----- downloading ----- */
  const asked = [];
  const ownBudget = {
    take() {
      const now = S._now();
      while (asked.length && Math.abs(now - asked[0]) > ASKS_WINDOW) asked.shift();
      return asked.length < asksNow() && !!asked.push(now);
    },
    // one that was called off was no download
    giveBack() { asked.pop(); }
  };

  // The download of one tile, joined if it is already running; null when the budget has none left. keep: it goes on
  // with nobody waiting for it.
  function download(at, budget, keep) {
    const had = downloads.get(at.key);
    if (had && !had.ctrl.signal.aborted) { had.keep = had.keep || !!keep; return had; }
    const from = budget || ownBudget;
    if (!from.take()) return null;
    const ctrl = new AbortController(), entry = { ctrl, users: 0, keep: !!keep, done: false };
    entry.callOff = () => { if (entry.done) return; ctrl.abort(); if (from.giveBack) from.giveBack(); };
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
    entry.promise = (async () => {
      let status = 0;
      try {
        const res = await S._fetch(MB.elevation.url(at.src, at.z, at.x, at.y),
          { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl.signal });
        status = res.status;
        const bytes = res.ok ? await res.arrayBuffer() : null;
        if (status !== 404 && !(bytes && bytes.byteLength)) return { failed: true, status };
        if (keep && !bytes) return { failed: true, status }; // a tile it once had: the old one is better than none
        const now = S._now();
        const rec = { key: at.key, status: bytes ? 200 : 404, bytes, size: bytes ? bytes.byteLength : 0, fetched: now, used: now };
        memPut(rec);
        if (!full) {
          touched.delete(at.key);
          queue.delete(at.key);
          queue.set(at.key, rec);
          if (queue.size > QUEUE_MAX) queue.delete(queue.keys().next().value);
          wake();
        }
        return rec;
      } catch (e) {
        return { failed: true, status }; // no connection, stalled, or called off
      } finally {
        clearTimeout(timer);
        entry.done = true;
        if (downloads.get(at.key) === entry) downloads.delete(at.key);
      }
    })();
    downloads.set(at.key, entry);
    return entry;
  }

  // The promise's answer, unless the caller calls it off first: then left() is told and the caller gets an AbortError.
  function unless(signal, p, left) {
    if (!signal) return p;
    return new Promise((res, rej) => {
      const off = () => { signal.removeEventListener('abort', off); if (left) left(); rej(abortError()); };
      if (signal.aborted) { off(); return; }
      signal.addEventListener('abort', off);
      p.then(v => { signal.removeEventListener('abort', off); res(v); }, e => { signal.removeEventListener('abort', off); rej(e); });
    });
  }

  function listen() {
    if (listening) return;
    listening = true;
    // A page being put away may not come back: what waits is written now, all of it.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') write(Infinity, true);
    });
  }

  const none = (reason, status) => ({ bytes: null, status: status || 0, reason, from: null });

  const S = MB.elevStore = {
    // One tile's bytes. src is a source record of MB.elevation or its id. A promise of
    //   { bytes, status, reason, from } and, where the kept tile is due to be fetched again, old: true
    // bytes: the caller's own copy of the encoded tile (an ArrayBuffer, free to transfer), or null, and then reason:
    //   'absent'   the service has no such tile (404)
    //   'failed'   no connection, a server error or a stalled request; not remembered, so asking again asks again
    //   'limit'    the budget allows no more downloads for now
    //   'unstored' not on this device (only with opts.local)
    // from: 'memory', 'database' or 'network'. It rejects only with an AbortError, when opts.signal says so; a
    // download is called off once everybody waiting for it has.
    // opts.local: only what the device has, never a request. opts.budget: { take() }, asked once for each download and
    // answering whether it may go out, and giveBack(), told of one that was called off; without one the store's own,
    // 1,500 in ten minutes and more for a large window.
    async get(src, z, x, y, opts) {
      const o = opts || {}, signal = o.signal;
      const at = { src: typeof src === 'string' ? MB.elevation.source(src) : src, z, x, y };
      at.key = at.src.id + '/' + z + '/' + x + '/' + y;
      if (signal && signal.aborted) throw abortError();
      listen();
      let rec = memGet(at.key), from = 'memory';
      if (!rec) {
        const stored = await unless(signal, look(at.key));
        rec = memGet(at.key); // (it may have been downloaded meanwhile)
        if (!rec && stored) { rec = stored; from = 'database'; memPut(rec); }
        if (signal && signal.aborted) throw abortError();
      }
      if (rec && !(rec.status === 404 && older(rec, KEEP_MISSING))) {
        touch(rec);
        if (rec.bytes && !o.local && older(rec, KEEP) && !tried.has(at.key)) {
          tried.add(at.key); // once a visit, whatever comes of it: the kept tile is what is shown
          download(at, o.budget, true);
        }
      } else if (o.local) {
        return none('unstored');
      } else {
        const job = download(at, o.budget);
        if (!job) return none('limit');
        job.users++;
        rec = await unless(signal, job.promise, () => { if (--job.users === 0 && !job.keep) job.callOff(); });
        if (rec.failed) return none('failed', rec.status);
        from = 'network';
      }
      const out = { bytes: rec.bytes && rec.bytes.slice(0), status: rec.status, reason: rec.bytes ? null : 'absent', from };
      if (o.local && rec.bytes && older(rec, KEEP) && !tried.has(at.key)) out.old = true;
      return out;
    },

    // Forget a tile whose bytes turned out not to be a picture: the next asking downloads it again.
    async drop(src, z, x, y) {
      const key = (typeof src === 'string' ? src : src.id) + '/' + z + '/' + x + '/' + y;
      memDrop(key); queue.delete(key); touched.delete(key);
      if (writing) await writing;
      const d = await db();
      if (d) await run(d, 'readwrite', (info, tiles) => { info.delete(key); tiles.delete(key); }).catch(() => {});
    },

    // Whether an offline area needs this tile: it is then neither trimmed nor cleared. js/offline.js will answer it.
    isPinned(sourceId, z, x, y) { return false; },

    // Bytes kept on this device, as last counted. It never opens the database.
    stored() {
      if (total != null) return total;
      try { return Math.max(0, +localStorage.getItem(SIZE_KEY) || 0); } catch (e) { return 0; }
    },

    // Delete what is stored, except what an offline area holds. { done: whether it could, kept: how many tiles stayed }
    async clear() {
      mem.clear(); memBytes = 0;
      queue.clear(); touched.clear(); tried.clear();
      if (writing) await writing;
      retryAt = 0; // the user is asking: try the database again, however recently it refused
      const d = await db();
      if (!d) return { done: this.stored() === 0, kept: 0 };
      try {
        const stay = (await infos(d)).filter(r => held(r.key));
        const keep = new Set(stay.map(r => r.key));
        await run(d, 'readwrite', (info, tiles, after) => {
          if (!keep.size) { info.clear(); tiles.clear(); return; }
          // what another window has added since is cleared too
          after(info.getAllKeys(), keys => keys.forEach(k => { if (!keep.has(k)) { info.delete(k); tiles.delete(k); } }));
        });
        total = stay.reduce((n, r) => n + weight(r), 0); loose = 0; since = 0; full = false;
        counted();
        return { done: true, kept: stay.filter(r => r.status !== 404).length };
      } catch (e) { return { done: false, kept: 0 }; }
    },

    // Resolves once everything waiting has been written (the tests).
    async flush() {
      while (writing || queue.size || touched.size) await write(Infinity);
      if (conn && total == null) await count().catch(() => {});
    },

    // Bytes on this device before the least recently used tiles go: about 2,000 tiles, 800 on a phone.
    limit() {
      const phone = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || (navigator.deviceMemory && navigator.deviceMemory <= 4);
      return (phone ? 100 : 250) * MEG;
    },

    /* ----- seams the tests replace, and the memory bound they shrink ----- */
    _fetch: (u, o) => fetch(u, o),
    _now: () => Date.now(), // the time of day: what is kept outlives the visit
    _memory: (navigator.deviceMemory && navigator.deviceMemory <= 4 ? 8 : 16) * MEG,
    _stats: () => ({ memory: mem.size, memoryBytes: memBytes, queued: queue.size, downloads: downloads.size, open: !!conn, full })
  };
})(window.MB);
