// As much of IndexedDB as the elevation store uses, in memory: requests answered in later turns, a transaction that
// commits once nothing more is asked of it and undoes everything when it is aborted. A test can make it misbehave:
//   refuse    open() throws (private browsing in some browsers), fails ('error') or never answers ('silent')
//   quota     bytes the tiles may take before a write is answered with QuotaExceededError
// and look at what happened: opens, transactions ({ mode, puts }), stores.
'use strict';

module.exports = function fakeIndexedDB(opts) {
  const db = Object.assign({ refuse: null, quota: Infinity, opens: 0, transactions: [], stores: {}, handles: [] }, opts);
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
        const before = names.map(n => [n, new Map(db.stores[n])]);
        const t = { error: null, open: 0, done: false };
        const seen = { mode, puts: 0 };
        db.transactions.push(seen);
        t.abort = e => {
          if (t.done) return;
          t.done = true; t.error = e || null;
          before.forEach(([n, was]) => { db.stores[n].clear(); was.forEach((v, k) => db.stores[n].set(k, v)); });
          setImmediate(() => t.onabort && t.onabort());
        };
        const ask = fn => {
          const q = {};
          t.open++;
          setImmediate(() => {
            if (t.done) return;
            try { q.result = fn(); } catch (e) { t.abort(e); return; }
            if (q.onsuccess) q.onsuccess();
            t.open--;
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
              rows.set(key, v);
            }),
            delete: k => ask(() => { rows.delete(k); }),
            clear: () => ask(() => { rows.clear(); })
          };
        };
        let idle = 0;
        const turn = () => {
          if (t.done) return;
          idle = t.open ? 0 : idle + 1;
          if (idle < 2) { setImmediate(turn); return; }
          t.done = true;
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
  // Another window asks for it to be let go of, and the browser throwing it away.
  db.upgrade = () => db.handles.forEach(d => { if (!d.closed) d.onversionchange(); });
  db.vanish = () => { db.stores = {}; db.handles.forEach(d => { if (!d.closed) { d.closed = true; d.onclose(); } }); };
  return db;
};
