// As much of IndexedDB as the elevation store uses, in memory: requests answered in later turns, a transaction that
// commits once nothing more is asked of it, or when told to, and undoes everything when it is aborted. As in a browser
// it can be asked anything, and be told to commit, only in the turn it was made in and in the answers to its own
// requests. A test can make it misbehave:
//   refuse    open() throws (private browsing in some browsers), fails ('error') or never answers ('silent')
//   quota     bytes the tiles may take before a write is answered with QuotaExceededError
//   byHand    false: a browser whose transactions have no commit()
// let the page go (leave: what has not been committed by hand by then is undone), and look at what happened: opens,
// transactions ({ mode, puts, committed }), stores.
'use strict';

module.exports = function fakeIndexedDB(opts) {
  const db = Object.assign({ refuse: null, quota: Infinity, byHand: true, live: new Set(), opens: 0, transactions: [], stores: {}, handles: [] }, opts);
  const sizeOf = v => (v && v.byteLength) || 0;
  const held = () => Array.from((db.stores.tiles || new Map()).values()).reduce((n, v) => n + sizeOf(v), 0);
  const named = name => Object.assign(new Error(name), { name });

  function handle() {
    const d = {
      closed: false,
      objectStoreNames: { contains: n => !!db.stores[n] },
      createObjectStore(n, o) { db.stores[n] = new Map(); db.stores[n].keyPath = o && o.keyPath; },
      close() { d.closed = true; },
      transaction(names, mode) {
        if (d.closed) throw named('InvalidStateError');
        const undo = []; // what this one has changed, and nobody else's writes
        const change = (rows, k, fn) => { const had = rows.has(k), was = rows.get(k); undo.push(() => (had ? rows.set(k, was) : rows.delete(k))); fn(); };
        const t = { error: null, open: 0, done: false, active: true };
        setImmediate(() => { t.active = false; });
        const seen = { mode, puts: 0, committed: false };
        db.transactions.push(seen);
        t.abort = e => {
          if (t.done) return;
          t.done = true; t.error = e || null; db.live.delete(t);
          while (undo.length) undo.pop()();
          setImmediate(() => t.onabort && t.onabort());
        };
        db.live.add(t);
        t.left = () => { if (!seen.committed) t.abort(); };
        if (db.byHand) t.commit = () => { if (!t.active || t.done || seen.committed) throw named('InvalidStateError'); seen.committed = true; };
        const ask = fn => {
          if (!t.active || t.done || seen.committed) throw named('TransactionInactiveError');
          const q = {};
          t.open++;
          setImmediate(() => {
            if (t.done) return;
            try { q.result = fn(); } catch (e) { t.abort(e); return; }
            t.active = true;
            try { if (q.onsuccess) q.onsuccess(); } finally { t.active = false; t.open--; }
          });
          return q;
        };
        t.objectStore = n => {
          const rows = db.stores[n];
          return {
            get: k => ask(() => (rows.keyPath && rows.get(k) ? Object.assign({}, rows.get(k)) : rows.get(k))),
            getAll: () => ask(() => Array.from(rows.values()).map(v => Object.assign({}, v))),
            getAllKeys: () => ask(() => Array.from(rows.keys())),
            put: (v, k) => ask(() => {
              const key = rows.keyPath ? v[rows.keyPath] : k;
              if (held() - sizeOf(rows.get(key)) + sizeOf(v) > db.quota) throw named('QuotaExceededError');
              seen.puts++;
              change(rows, key, () => rows.set(key, v));
            }),
            delete: k => ask(() => change(rows, k, () => rows.delete(k))),
            clear: () => ask(() => Array.from(rows.keys()).forEach(k => change(rows, k, () => rows.delete(k))))
          };
        };
        let idle = 0;
        const turn = () => {
          if (t.done) return;
          idle = t.open ? 0 : idle + 1;
          if (idle < 2) { setImmediate(turn); return; }
          t.done = true; db.live.delete(t);
          if (t.oncomplete) t.oncomplete();
        };
        setImmediate(turn);
        return t;
      }
    };
    db.handles.push(d);
    return d;
  }

  db.open = () => {
    db.opens++;
    if (db.refuse === 'throw') throw named('SecurityError');
    const r = {};
    if (db.refuse === 'silent') return r;
    setImmediate(() => {
      if (db.refuse === 'error') { if (r.onerror) r.onerror({ preventDefault() {} }); return; }
      r.result = handle();
      if (!db.stores.info && r.onupgradeneeded) r.onupgradeneeded();
      r.onsuccess();
    });
    return r;
  };
  db.leave = () => Array.from(db.live).forEach(t => t.left());
  // Another window asks for it to be let go of, and the browser throwing it away.
  db.upgrade = () => db.handles.forEach(d => { if (!d.closed) d.onversionchange(); });
  db.vanish = () => { db.stores = {}; db.handles.forEach(d => { if (!d.closed) { d.closed = true; d.onclose(); } }); };
  return db;
};
