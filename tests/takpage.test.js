'use strict';
// Live TAK, the page's side of it (js/tak.js): the block in the Data panel, the picture on the map, what is sent and
// what is never sent. The module runs in a sandbox with a stand-in map kit (as tests/mavlink.test.js has), a stand-in
// native bridge, and a clock and timers the test moves itself, so nothing here waits for real time.
//
// The CoT mapping (js/cot.js) is tested in tests/cot.test.js; here it is a stand-in whose events are JSON lines, so
// that what is checked is the page's own work: the escaping, the store, the drawing, the echo filter and the words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const flush = () => new Promise(r => setTimeout(r, 0));
// values from the sandbox are compared as plain data: their arrays and objects are another realm's
const same = (a, b, msg) => assert.deepEqual(a === undefined ? a : JSON.parse(JSON.stringify(a)), b, msg);
const HOSTILE = '<img src=x onerror=alert(1)>"\'&';

/* ---------------------------------------------------------------- a page, as far as js/tak.js uses one */
function el(tag) {
  const classes = new Set(), listeners = {}, stubs = {};
  const e = {
    tagName: String(tag || 'div').toUpperCase(), children: [], attrs: {}, style: {}, dataset: {},
    textContent: '', _html: '', hidden: false, parentNode: null, nodeType: 1,
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: c => classes.has(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : !!on; if (want) classes.add(c); else classes.delete(c); return want; }
    },
    get className() { return Array.from(classes).join(' '); },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    get innerHTML() { return e._html; },
    set innerHTML(v) { e._html = String(v); },
    setAttribute(k, v) { e.attrs[k] = String(v); },
    getAttribute(k) { return Object.hasOwn(e.attrs, k) ? e.attrs[k] : null; },
    hasAttribute(k) { return Object.hasOwn(e.attrs, k); },
    removeAttribute(k) { delete e.attrs[k]; },
    appendChild(c) { e.children.push(c); c.parentNode = e; return c; },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) e.children.splice(i, 1); return c; },
    get firstChild() { return e.children[0] || null; },
    get lastChild() { return e.children[e.children.length - 1] || null; },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener(t, fn) { const l = listeners[t] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    dispatch(t, ev) { (listeners[t] || []).slice().forEach(fn => fn(Object.assign({ type: t, target: e, preventDefault() {}, stopPropagation() {} }, ev || {}))); },
    listeners: t => (listeners[t] || []).slice(),
    // One stub per selector asked for: what the module writes into it is what the test reads back.
    querySelector(sel) { return Object.hasOwn(stubs, sel) ? stubs[sel] : (stubs[sel] = el('div')); },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() { e.focused = true; },
    blur() { e.focused = false; },
    click() { e.clicked = (e.clicked || 0) + 1; e.dispatch('click'); },
    getClientRects() { return [{}]; }
  };
  return e;
}
function fakeDoc(ids) {
  const byId = {};
  const doc = {
    createElement: el,
    getElementById: id => byId[id] || null,
    addEventListener(t, fn) { (doc._l = doc._l || {})[t] = (doc._l[t] || []).concat(fn); },
    dispatch(t, ev) { ((doc._l || {})[t] || []).forEach(fn => fn(ev || { type: t })); },
    querySelector: () => null,
    querySelectorAll: sel => doc.qsa[sel] || [],
    qsa: {},
    hidden: false
  };
  doc.body = el('body');
  (ids || []).forEach(id => { byId[id] = el('div'); });
  doc.ids = byId;
  return doc;
}

/* ---------------------------------------------------------------- a clock and timers the test drives */
function fakeTime(start) {
  let t = start, next = 1, step = 0;
  const timers = new Map();
  const D = function (...a) { return a.length ? new Date(...a) : new Date(t); };
  D.now = () => t;
  D.UTC = Date.UTC; D.parse = Date.parse; D.prototype = Date.prototype;
  return {
    Date: D,
    get: () => t,
    set: v => { t = v; },
    perfStep: v => { step = v; },
    performance: { now: () => { const v = t; t += step; return v; } }, // a step per call: the reading budget
    setInterval: (fn, every) => { const id = next++; timers.set(id, { fn, every: Math.max(1, every || 1), at: t + Math.max(1, every || 1), repeat: true }); return id; },
    setTimeout: (fn, wait) => { const id = next++; timers.set(id, { fn, every: 0, at: t + Math.max(0, wait || 0), repeat: false }); return id; },
    clearInterval: id => timers.delete(id),
    clearTimeout: id => timers.delete(id),
    pending: () => Array.from(timers.values()),
    count: () => timers.size,
    // Time forward, running every timer that falls due on the way.
    advance(ms) {
      const end = t + ms;
      for (let guard = 0; guard < 100000; guard++) {
        let pick = null, id = 0;
        timers.forEach((x, k) => { if (x.at <= end && (!pick || x.at < pick.at)) { pick = x; id = k; } });
        if (!pick) break;
        t = pick.at;
        if (pick.repeat) pick.at = t + pick.every; else timers.delete(id);
        pick.fn();
      }
      t = end;
    }
  };
}

/* ---------------------------------------------------------------- the map kit, as far as js/tak.js uses it */
function fakeKit(view) {
  const box = view || { s: -1, w: -1, n: 1, e: 1 };
  const bounds = {
    pad() { return bounds; },
    contains: ll => ll[0] >= box.s && ll[0] <= box.n && ll[1] >= box.w && ll[1] <= box.e,
    getNorth: () => box.n, getSouth: () => box.s, getEast: () => box.e, getWest: () => box.w
  };
  const layer = (type, opts, extra) => Object.assign({
    type, options: Object.assign({}, opts), events: {},
    on(ev, fn) { this.events[ev] = fn; return this; },
    addTo(m) { m.layers.add(this); this.onMap = true; return this; },
    setLatLng(ll) { this.ll = ll; return this; }, setLatLngs(lls) { this.lls = lls; return this; },
    setRadius(r) { this.radius = r; return this; },
    setStyle(s) { Object.assign(this.options, s); this.styled = (this.styled || 0) + 1; return this; },
    getElement() {
      if (this._el) return this._el;
      const e = this._el = el('div');
      const html = (this.options.icon && this.options.icon.html) || '';
      const dot = /mb-tak-pip/.test(html);
      const kids = dot ? ['i'] : ['i', 'i', 'span'];
      kids.forEach(k => e.appendChild(el(k)));
      if (/mb-tak-dir[^>]*hidden/.test(html)) e.children[0].hidden = true; // as the page would read it
      return e;
    }
  }, extra);
  const panes = {};
  const map = {
    layers: new Set(), box, bounds,
    removeLayer(l) { this.layers.delete(l); l.onMap = false; },
    createPane(name) { return (panes[name] = panes[name] || Object.assign(el('div'), { style: {} })); },
    getPane(name) { return panes[name] || null; },
    viewBounds() { return bounds; },
    on(ev, fn) { (this._on = this._on || {})[ev] = fn; },
    closePopup(p) { if (p && p.events.remove) p.events.remove(); },
    distance: () => 0,
    panes
  };
  const kit = {
    marker: (ll, o) => layer('marker', o, { ll }),
    divIcon: o => o,
    polyline: (lls, o) => layer('polyline', o, { lls }),
    polygon: (lls, o) => layer('polygon', o, { lls }),
    circle: (ll, o) => layer('circle', o, { ll, radius: o.radius }),
    popup: o => layer('popup', o, {
      setContent(n) { this.content = n; return this; }, getContent() { return this.content; },
      openOn() { this.open = true; return this; }
    }),
    DomEvent: { stopPropagation() {} }
  };
  return { kit, map };
}

/* ---------------------------------------------------------------- the CoT mapping, as a stand-in */
// An event here is one JSON line: { uid, type, item? }. The real reader is tests/cot.test.js's subject.
function fakeCot() {
  return {
    LIMITS: { event: 262144, uid: 128, type: 64, callsign: 96, remarks: 4096, points: 2000, nodes: 5000, depth: 12, attr: 4096 },
    parseOne(text) { try { const o = JSON.parse(text); return o && typeof o === 'object' && o.uid ? o : null; } catch (e) { return null; } },
    read(ev, now) {
      if (ev.type === 't-x-d-d') return { remove: ev.uid };
      if (/^t-x-/.test(ev.type)) return { ignored: 'control' };
      if (/^b-t-f/.test(ev.type)) return { ignored: 'chat' };
      const item = Object.assign({
        kind: 'contact', aff: 'f', name: '', lat: 0, lon: 0, hae: null, course: null, speed: null, team: '', role: '',
        color: null, opacity: 1, fill: null, fillOpacity: 0.2, weight: null, latlngs: null, radius: null, remarks: '',
        attrs: {}, time: now, start: now, stale: now + 300000
      }, ev.item || {});
      item.uid = ev.uid; item.type = ev.type;
      return { item };
    },
    teamColor: name => ({ Cyan: '#00ffff', Red: '#ff0000', Green: '#00ff00' }[name] || null),
    toXml: ev => '<event uid="' + ev.uid + '"/>',
    // (the real one puts the callsign, the team, the course and the remarks into `detail`; here they stay where the
    //  test can read them)
    wire: ev => ({ uid: ev.uid, type: ev.type, staleS: 300, lat: ev.lat || 0, lon: ev.lon || 0, detail: [], remarks: ev.remarks, callsign: ev.callsign, course: ev.course }),
    position: o => Object.assign({ wire: 'position' }, o),
    deleteEvent: uid => ({ uid, type: 't-x-d-d' }),
    // As js/cot.js does it: an object that came from a contact (an a-* type) goes out under this device's own uid,
    // so that sending it cannot overwrite the teammate it was copied from; a marker or a shape keeps its uid.
    fromFeature: (d, ctx) => {
      if (d.type === 'svg' || d.nothing) return null;
      const own = !(d.tak && typeof d.tak.uid === 'string' && d.tak.uid) || /^a-/.test((d.tak && d.tak.type) || '');
      return { uid: own ? 'GenGIS-' + ctx.projectId + '-' + d.id : d.tak.uid, type: (d.tak && d.tak.type) || 'b-m-p-s-m', lat: 1, lon: 2 };
    },
    toFeature: (item, base) => ({ type: 'marker', latlng: [item.lat, item.lon], name: item.name, style: base, tak: { uid: item.uid, type: item.type } }),
    openFiles: () => Promise.resolve(0),
    exportPackage: () => Promise.resolve(),
    sortPackages: files => Promise.resolve({ tak: [], rest: files })
  };
}

/* ---------------------------------------------------------------- the native bridge, as a stand-in */
function fakeBridge(o) {
  const st = () => ({ client: { subject: 'user1', issuer: 'Test CA', validTo: Date.UTC(2027, 11, 30), fingerprint: 'AA:BB:CC' }, ca: [], kept: true });
  const b = Object.assign({
    available: true, calls: [], sent: [], pings: [], passwords: [], reply: null, state_: st(),
    state() { b.calls.push(['state']); return Promise.resolve(b.state_); },
    connect(token, host, port) { b.calls.push(['connect', token, host, port]); return Promise.resolve(b.reply || { ok: true }); },
    disconnect(token) { b.calls.push(['disconnect', token]); },
    send(token, wire) { b.sent.push({ token, wire }); return Promise.resolve(b.sendReply || { ok: true }); },
    ping(token, on) { b.pings.push(on); return Promise.resolve({ ok: true }); },
    confirmPin(host, port) { b.calls.push(['confirmPin', host, port]); return Promise.resolve(b.pinReply || { ok: true }); },
    importPackage() { b.calls.push(['importPackage']); return Promise.resolve(b.pkg || { canceled: true }); },
    pickCert(kind) { b.calls.push(['pickCert', kind]); return Promise.resolve(b.pick || { ok: true, state: st() }); },
    unlockCert(kind, password) { b.passwords.push(password); return Promise.resolve(b.unlock || { ok: true, state: st() }); },
    forget() { b.calls.push(['forget']); b.state_ = { client: null, ca: [], kept: false }; return Promise.resolve({ ok: true }); },
    onEvents(fn) { b.events = fn; },
    onStatus(fn) { b.status = fn; }
  }, o || {});
  return b;
}

/* ---------------------------------------------------------------- the module in a sandbox */
function load(opts) {
  opts = opts || {};
  const time = fakeTime(opts.start || Date.UTC(2026, 11, 30, 12, 0, 0));
  const doc = fakeDoc(opts.ids || []);
  const bridge = opts.noBridge ? null : fakeBridge(opts.bridge);
  const { kit, map } = fakeKit(opts.view);
  const said = [];
  const MB = {
    settings: opts.settings ? JSON.parse(JSON.stringify(opts.settings)) : {},
    state: { units: 'metric', projectId: opts.projectId || 'P1', layers: [], activeLayerId: 'L1' },
    tools: { current: 'select' }, featureLayers: {}, currentStyle: { color: '#ffffff' }, APP: { version: '1.2.3' },
    kit, map, selected: null,
    saves: 0, autosaves: 0, toasts: said, commits: [], restored: [], emitted: [],
    saveSettings() { MB.saves++; },
    autosave() { MB.autosaves++; },
    toast(m) { said.push(m); },
    ask: () => Promise.resolve(true),
    on() {}, emit(ev) { MB.emitted.push(ev); },
    deepClone: v => JSON.parse(JSON.stringify(v)),
    batch(fn) { return fn(); },
    commit(label) { MB.commits.push(label); },
    activeLayer: () => ({ id: 'L1', name: 'Layer 1' }),
    restoreFeature(d) { MB.restored.push(d); return { mb: { id: 'new' } }; },
    serializeFeature: layer => Object.assign({ id: layer.mb.id, type: layer.mb.type }, layer.mb.tak ? { tak: layer.mb.tak } : {}),
    chosenZoom: () => (opts.zoom == null ? 10 : opts.zoom),
    formatLatLng: ll => ll.lat.toFixed(5) + ', ' + ll.lng.toFixed(5),
    formatDistance: m => Math.round(m) + ' m',
    locate: opts.locate || {},
    mavlink: opts.mavlink || null,
    data: {
      dotHtml: (id, state, title) => `<span class="ds-dot ${state}" id="${id}" title="${title}"></span>`,
      setDot: (el2, state, title) => { if (el2) { el2.dot = state; el2.title = title; } },
      infoIcon: t => `<span class="ds-info" aria-label="About this source: ${MB.escapeHtml(t)}">i</span>`,
      sourceOpen: () => true
    },
    ui: { openDialog(d) { d.classList.remove('hidden'); d.opened = true; }, closeDialog(d) { d.classList.add('hidden'); }, wireDialog(d) { d.wired = true; } }
  };
  const ctx = {
    MB, console, Date: time.Date, Math, JSON, Object, Array, Number, String, Boolean, Error, Promise, Set, Map, RegExp, isFinite, parseInt, parseFloat,
    performance: time.performance, setInterval: time.setInterval, clearInterval: time.clearInterval,
    setTimeout: time.setTimeout, clearTimeout: time.clearTimeout,
    document: doc, navigator: { onLine: opts.online !== false }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: !!opts.coarse, addEventListener() {} }),
    crypto: { getRandomValues(a) { for (let i = 0; i < a.length; i++) a[i] = i + 1; return a; } },
    TextDecoder, URL,
    gengisDesktop: bridge ? { tak: bridge } : undefined,
    addEventListener(t, fn) { (ctx._l = ctx._l || {})[t] = (ctx._l[t] || []).concat(fn); },
    fire(t, ev) { ((ctx._l || {})[t] || []).forEach(fn => fn(ev || { type: t })); }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/tak.js']) vm.runInContext(read(f), ctx, { filename: f });
  // js/util.js brings the real escaping, icons and status-line writers; the few of its helpers that would open a
  // dialog or read a real map are the test's own again (it defines them as the page does).
  MB.toast = m => said.push(m);
  MB.ask = () => Promise.resolve(true);
  MB.chosenZoom = () => (opts.zoom == null ? 10 : opts.zoom);
  MB.cot = opts.cot || fakeCot();
  const T = MB.tak;
  return { MB, T, bridge, time, doc, map, kit, ctx, said };
}

// A loaded module with the link open and a batch of events ready to hand in.
function connected(opts) {
  const a = load(Object.assign({ settings: { tak: Object.assign({ host: '10.0.0.5:8089', on: true }, (opts || {}).conf) } }, opts));
  a.T.init();
  a.bridge.status(a.T.rt.token, { state: 'open', peer: { subject: 'takserver', validTo: 0, fingerprint: 'AA' }, pinned: false });
  a.feed = (list, dropped) => { a.bridge.events(a.T.rt.token, list.map(x => JSON.stringify(x)), dropped || 0); a.T.render(); };
  return a;
}
const contact = (uid, o) => ({ uid, type: 'a-f-G-U-C', item: Object.assign({ kind: 'contact', aff: 'f', lat: 0.1, lon: 0.1 }, o) });

/* ================================================================ the panel */

test('TAK without a native link: the files are there, the live part is not', () => {
  const a = load({ noBridge: true });
  a.T.init();
  const html = a.T.panelHtml('', 'all');
  assert.match(html, /Live TAK works in the GenGIS desktop and Android apps\. Files work here\./);
  assert.match(html, /Import TAK file/);
  assert.match(html, /Export data package/);
  for (const gone of ['TAK server', 'Import connection package', 'Send my position', 'takStatus']) {
    assert.ok(!html.includes(gone), 'no connection control in a web page: ' + gone);
  }
  assert.equal(a.T.enabledCount(), 0);
  assert.equal(a.time.count(), 0, 'and no timer runs');
});

test('TAK with a native link: the whole block, and both states of everything that comes and goes', async () => {
  const a = load({ settings: { tak: { host: '10.0.0.5:8089' } } });
  a.T.init();
  await flush(); // the stored certificate is asked for
  assert.deepEqual(a.bridge.calls.map(c => c[0]), ['state'],
    'the one call a start makes is state(), which reads what is stored and touches no secret store of the system');
  let html = a.T.panelHtml('', 'all');
  assert.match(html, /Positions, markers and shapes from a TAK server\. Nothing is sent until you send it\./);
  assert.match(html, /data-act="tak-toggle"/);
  assert.match(html, /placeholder="192\.168\.1\.20:8089"/);
  assert.match(html, /data-keep-focus/, 'the address box keeps the keyboard while the panel is drawn anew');
  assert.match(html, /Certificate: user1 · until 2027-12-30/);
  assert.match(html, /Import connection package/);
  assert.match(html, /data-act="tak-forget">/, 'a stored certificate can be forgotten');
  assert.match(html, /Blue: friend\. Red: hostile\. Green: neutral\. Yellow: unknown\. Faded: out of date\./);
  assert.match(html, /Send my position/);
  assert.match(html, /Publish drones \(MAVLink\)/);
  assert.match(html, /Keep-alive ping/);
  assert.match(html, /Sends a small message every 30 s so the server keeps the connection\. It holds no position\./);
  assert.match(html, /id="takSelfFields" hidden/, 'the callsign, team and role are shown only while the switch is on');
  assert.match(html, /<div class="btn-row" hidden><button[^>]*data-act="tak-check"/, 'nothing to check while no certificate was refused');
  assert.ok(!/id="takSent"[^>]*>Sent/.test(html), 'and nothing was sent yet');
  // with no certificate stored, Forget is gone and the line says so
  a.T.cert = { client: null, ca: [], kept: false };
  html = a.T.panelHtml('', 'all');
  assert.match(html, /No certificate yet/);
  assert.match(html, /data-act="tak-forget" hidden>/, 'and nothing to forget');
  // a refused certificate: the button that opens the native check
  a.T.rt.on = true; a.T.rt.code = 'NAME_MISMATCH';
  assert.match(a.T.panelHtml('', 'all'), /<div class="btn-row"><button[^>]*data-act="tak-check"[^>]*>[\s\S]*?Check certificate/);
  // the switch on: its own state, both in the box and in the item's class
  a.T.rt.code = null; a.T.rt.link = 'open';
  assert.match(a.T.panelHtml('', 'all'), /data-item on" id="takItem"/);
  assert.match(a.T.panelHtml('', 'all'), /data-act="tak-toggle" checked/);
  // whatever comes and goes is hidden, never left out: the panel keeps its shape, so the address box being typed in
  // is patched and not built again under the keyboard (js/datalayers.js patches a panel of the same shape)
  // the shape js/datalayers.js compares: the elements in order, with the attributes it goes by (id, data-act, type)
  const shape = h => (h.match(/<[a-z0-9]+|\bid="[^"]*"|\bdata-act="[^"]*"|\btype="[^"]*"/g) || []).join('|');
  a.T.cert = { client: { subject: 'user1', validTo: Date.UTC(2027, 11, 30) }, ca: [], kept: true };
  const withCert = a.T.panelHtml('', 'all');
  a.T.cert = { client: null, ca: [], kept: false };
  a.T.rt.code = 'PIN_CHANGED';
  a.T.conf().self = true;
  assert.equal(shape(a.T.panelHtml('', 'all')), shape(withCert));
});

test('a switch saved as on from an earlier session goes on, and no project changes it', async () => {
  const a = load({ settings: { tak: { host: '10.0.0.5:8089', on: true, self: true, mav: true } } });
  a.T.init();
  await flush();
  assert.equal(a.T.rt.on, true, 'the link is this device\'s own choice and stands across restarts');
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'connect').length, 1);
  assert.match(a.T.panelHtml('', 'all'), /data-act="tak-toggle" checked/, 'and the panel says so plainly');
  assert.match(a.T.panelHtml('', 'all'), /id="takSelf" checked/);
  // nothing in the module reads or writes a project: no applyConf, and the settings never go through autosave
  const src = read('js/tak.js');
  assert.ok(!/applyConf/.test(src), 'no project hook');
  assert.ok(!/MB\.autosave\(/.test(src), 'and never MB.autosave');
  assert.match(src, /save\(\) \{ MB\.saveSettings\(\); \}/);
  assert.equal(a.MB.autosaves, 0);
  assert.ok(a.MB.saves > 0);
});

test('every piece of a saved setting is checked as it is read (localStorage is edited by hand)', () => {
  const a = load({ settings: { tak: { host: { nope: 1 }, port: 99999, on: 'yes', labels: 0, uid: 'evil-uid', callsign: 'x'.repeat(400) + '\u0000', team: 'Rainbow', role: '<script>', self: 1, selfEvery: -4, mav: 'x', ping: 'x' } } });
  const cf = a.T.conf();
  assert.equal(cf.host, '');
  assert.equal(cf.port, 8089);
  assert.equal(cf.on, true);
  assert.equal(cf.labels, false);
  assert.equal(cf.uid, '', 'a uid that is not this app\'s is dropped, not sent');
  assert.equal(cf.callsign.length, 96, 'the callsign is cut to the limit');
  assert.ok(!/\u0000/.test(cf.callsign), 'and holds no control characters');
  assert.equal(cf.team, 'Cyan', 'a team outside the list falls back');
  assert.equal(cf.role, 'Team Member');
  assert.equal(cf.selfEvery, 10, 'and so does a period outside the range');
  assert.equal(cf.self, true);
  // a settings object that is not an object at all
  const b = load({ settings: { tak: ['nonsense'] } });
  assert.equal(b.T.conf().port, 8089);
});

test('the panel is built from texts, never from an event or a setting (markup stays text)', async () => {
  const a = connected({ conf: { callsign: HOSTILE, host: HOSTILE } });
  await flush();
  a.feed([contact('u1', { name: HOSTILE, team: HOSTILE })]);
  const html = a.T.panelHtml('', 'all');
  assert.ok(!html.includes('<img src=x'), 'no element from a callsign or an address');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'it is shown as the text it is');
  assert.ok(!a.T.statusText().includes('<img'), 'nor in the status line');
});

/* ================================================================ the picture */

test('contacts, markers and shapes are drawn in their own panes, and in nobody else\'s', () => {
  const a = connected();
  assert.equal(a.map.panes['mb-tak'].style.zIndex, 622, 'symbols over vessels, under aircraft');
  assert.equal(a.map.panes['mb-tak-shape'].style.zIndex, 610, 'shapes over the user\'s objects');
  a.feed([
    contact('c1', { name: 'Alpha', aff: 'h' }),
    { uid: 'm1', type: 'b-m-p-s-m', item: { kind: 'marker', aff: null, lat: 0.2, lon: 0.2, color: '#00ff00' } },
    { uid: 's1', type: 'u-d-f', item: { kind: 'polygon', aff: 'n', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.2], [0.2, 0.2]] } },
    { uid: 's2', type: 'u-d-c-c', item: { kind: 'circle', aff: 'f', lat: 0.1, lon: 0.1, radius: 500 } }
  ]);
  const recs = n => a.T.items.get(n);
  assert.equal(recs('c1').marker.options.pane, 'mb-tak');
  assert.match(recs('c1').marker.options.icon.className, /mb-tak-h/, 'a hostile frame');
  assert.equal(recs('m1').marker.options.icon.className, 'mb-tak mb-tak-dot');
  // the dot is drawn by the element inside the marker alone: the marker's own class says which kind it is and
  // draws nothing, or the two circles would lie over each other and only half the color would show
  assert.equal(recs('m1').marker.options.icon.html, '<i class="mb-tak-pip"></i>');
  assert.equal(recs('s1').shape.type, 'polygon');
  assert.equal(recs('s1').shape.options.pane, 'mb-tak-shape');
  assert.equal(recs('s2').shape.type, 'circle');
  assert.equal(recs('s2').shape.radius, 500);
  assert.equal(a.T.drawn.contacts, 1);
  assert.equal(a.T.drawn.shapes, 2);
  // the course arrow only while it is moving, and it lies on the ground so a turned map keeps its direction
  a.feed([contact('c1', { name: 'Alpha', course: 90, speed: 4 })]);
  const marker = recs('c1').marker, html = marker.options.icon.html;
  assert.match(html, /class="mb-tak-dir mb-ground-angle"/);
  assert.equal(marker.getElement().firstChild.style.transform, 'rotate(90deg)');
  assert.equal(marker.getElement().firstChild.hidden, false);
  a.feed([contact('c1', { name: 'Alpha', course: 90, speed: 0 })]);
  assert.equal(marker.getElement().firstChild.hidden, true, 'standing still: no arrow');
  // a contact with no callsign carries no label, and is still named in its details
  a.feed([contact('ATAK-9', { lat: 0.3, lon: 0.3 })]);
  assert.equal(recs('ATAK-9').marker.getElement().lastChild.textContent, '', 'no callsign: no label');
  a.T.select('ATAK-9');
  assert.match(a.T.popup.getContent().querySelector('.mb-popup-title').innerHTML, /ATAK-9/);
});

test('a contact wears its team color; a marker or a shape is no friend or foe', () => {
  const a = connected();
  a.feed([
    contact('c1', { name: 'Alpha', team: 'Red' }),                       // a team, no color of its own
    contact('c2', { name: 'Bravo', team: 'Nonsense' }),                   // a team nobody knows: its affiliation
    contact('c3', { name: 'Charlie', team: 'Red', color: '#123456' }),    // its own color wins
    { uid: 'm1', type: 'b-m-p-s-m', item: { kind: 'marker', aff: null, lat: 0.1, lon: 0.1, color: '#00ff00' } }
  ]);
  const col = uid => a.T.items.get(uid).marker.getElement().style.color;
  assert.equal(col('c1'), '#ff0000', 'the TAK team color (MB.cot.teamColor)');
  assert.equal(col('c2'), '#6ec1ff', 'friend blue');
  assert.equal(col('c3'), '#123456');
  assert.equal(col('m1'), '#00ff00');
  // a marker has no side: its details do not read "Unknown"
  a.T.select('m1');
  assert.equal(a.T.popup.getContent().querySelector('.mb-popup-title').innerHTML.includes('Unknown'), false);
  a.T.select('c2');
  assert.match(a.T.popup.getContent().querySelector('.mb-popup-title').innerHTML, /Friend/, 'a contact says which side it is on');
});

test('a name, a team and a type from an event are text in the label and in the popup, never HTML', () => {
  const a = connected();
  a.feed([contact('u1', { name: HOSTILE, team: HOSTILE, role: HOSTILE, remarks: HOSTILE })]);
  const rec = a.T.items.get('u1'), icon = rec.marker.options.icon;
  assert.ok(!icon.html.includes('<img src=x'), 'the marker is built before the name is known');
  assert.equal(rec.marker.getElement().lastChild.textContent, HOSTILE, 'the label is written as text');
  a.T.select('u1');
  const node = a.T.popup.getContent();
  const title = node.querySelector('.mb-popup-title').innerHTML, rows = node.querySelector('.mb-datatable').innerHTML;
  for (const h of [title, rows]) {
    assert.ok(!h.includes('<img src=x'), 'escaped: ' + h.slice(0, 60));
    assert.ok(h.includes('&lt;img src=x'));
  }
  assert.ok(rows.includes('Remarks'), 'the remarks are shown');
  assert.ok(!/href|<a /.test(rows), 'and are never a link');
});

test('an item goes faded before its stale time and is taken off the map after it', () => {
  const a = connected();
  const t0 = a.time.get();
  a.feed([{ uid: 'u1', type: 'a-f-G-U-C', item: { kind: 'contact', aff: 'f', lat: 0.1, lon: 0.1, time: t0, start: t0, stale: t0 + 60000 } }]);
  const rec = a.T.items.get('u1');
  assert.equal(a.T.stale(rec.item, a.time.get()), false);
  a.time.set(t0 + 46000); // the last quarter of its life
  assert.equal(a.T.stale(rec.item, a.time.get()), true);
  a.T.render();
  assert.equal(rec.marker.getElement().classList.contains('stale'), true);
  a.time.set(t0 + 61000);
  a.T.expire();
  assert.ok(a.T.items.has('u1'), 'still there for a grace of 30 s');
  a.time.set(t0 + 60000 + 31000);
  a.T.expire();
  assert.ok(!a.T.items.has('u1'), 'then gone');
  assert.equal(a.map.layers.size, 0, 'with nothing of it left on the map');
});

test('a delete event takes its item off the map', () => {
  const a = connected();
  a.feed([contact('u1')]);
  assert.ok(a.T.items.has('u1'));
  a.feed([{ uid: 'u1', type: 't-x-d-d' }]);
  assert.ok(!a.T.items.has('u1'));
  assert.equal(a.map.layers.size, 0);
});

test('nothing this device put on the server is drawn back from it', async () => {
  const a = connected({ conf: { uid: 'GenGIS-0102030405060708' } });
  a.MB.featureLayers.obj7 = { mb: { id: 'obj7', type: 'marker' } };
  await a.T.sendFeature({ mb: { id: 'obj7', type: 'marker' } });
  a.feed([
    contact('GenGIS-P1-obj7'),            // the object it just sent, named the way this project names it
    contact('GenGIS-0102030405060708'),   // its own contact
    contact('GenGIS-0102030405060708.mav.3'), // a vehicle it published
    contact('GenGIS-OTHER-obj7'),         // another project's object, which is not ours
    contact('ATAK-1')
  ]);
  assert.deepEqual([...a.T.items.keys()], ['GenGIS-OTHER-obj7', 'ATAK-1']);
});

test('only what is in and near the view is drawn, and never more than the caps', () => {
  const a = connected({ view: { s: -1, w: -1, n: 1, e: 1 } });
  a.feed([contact('in', { lat: 0.5, lon: 0.5 }), contact('out', { lat: 40, lon: 40 })]);
  assert.ok(a.T.items.get('in').marker, 'in view: drawn');
  assert.equal(a.T.items.get('out').marker, null, 'out of view: kept, not drawn');
  // the drawn caps
  const many = [];
  for (let i = 0; i < 1600; i++) many.push(contact('c' + i, { lat: 0.001 * (i % 100), lon: 0.001 * i / 100 }));
  for (let i = 0; i < 600; i++) many.push({ uid: 's' + i, type: 'u-d-f', item: { kind: 'line', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0.1, 0.1]] } });
  a.feed(many);
  assert.equal(a.T.drawn.symbols, 1500);
  assert.equal(a.T.drawn.shapes, 500);
  assert.ok(a.T.capped > 0);
  assert.match(a.T.statusText(), /2,000 drawn; zoom in for the rest/, 'the number drawn, both caps counted');
});

test('the store holds 5,000 items: at the cap the one that goes out of date first goes', () => {
  const a = connected();
  const t0 = a.time.get(), list = [];
  for (let i = 0; i < 5200; i++) list.push({ uid: 'u' + i, type: 'a-f-G-U-C', item: { kind: 'contact', aff: 'f', lat: 40, lon: 40, time: t0, start: t0, stale: t0 + 10000 + i } });
  a.bridge.events(a.T.rt.token, list.map(x => JSON.stringify(x)), 0);
  assert.ok(a.T.items.size <= 5000 && a.T.items.size > 4500, 'the store is held at its cap: ' + a.T.items.size);
  assert.ok(!a.T.items.has('u0'), 'the earliest stale time went');
  assert.ok(!a.T.items.has('u249'), 'with the rest of the oldest batch');
  assert.ok(a.T.items.has('u5199'), 'and what came last is there');
});

test('a flood of events is read within the time budget, and the rest is counted as skipped', () => {
  const a = connected();
  a.time.perfStep(1); // a millisecond of work per event
  const list = [];
  for (let i = 0; i < 50000; i++) list.push(JSON.stringify(contact('u' + i, { lat: 0.1, lon: 0.1 })));
  a.bridge.events(a.T.rt.token, list, 12);
  assert.ok(a.T.rt.got <= 40, 'reading stops after 30 ms: ' + a.T.rt.got);
  assert.ok(a.T.rt.dropped > 49000, 'and the rest is dropped and counted');
  assert.match(a.T.statusText(), /skipped/);
  assert.ok(a.T.rt.dropped >= 12, 'what native code dropped is counted too');
});

test('labels show while few contacts are drawn, or the map is zoomed in', () => {
  const a = connected({ zoom: 8 });
  const list = [];
  for (let i = 0; i < 200; i++) list.push(contact('c' + i, { lat: 0.001 * i, lon: 0.001 * i }));
  a.feed(list);
  assert.equal(a.map.panes['mb-tak'].classList.contains('labels'), false, 'too many at a wide zoom');
  a.MB.chosenZoom = () => 13;
  a.T.applyPaneState();
  assert.equal(a.map.panes['mb-tak'].classList.contains('labels'), true);
  a.T.conf().labels = false;
  a.T.applyPaneState();
  assert.equal(a.map.panes['mb-tak'].classList.contains('labels'), false, 'and never with Labels off');
});

test('whatever goes by the zoom goes by the one that is shown', () => {
  assert.doesNotMatch(read('js/tak.js'), /map\.getZoom\(\)/);
  assert.match(read('js/tak.js'), /MB\.chosenZoom\(\)/);
});

test('switched off, TAK costs nothing: no timer, no item, nothing on the map', () => {
  const a = connected();
  a.feed([contact('u1'), { uid: 's1', type: 'u-d-f', item: { kind: 'line', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0.1, 0.1]] } }]);
  assert.ok(a.time.count() > 0, 'while it is on, it draws and counts down');
  assert.equal(a.map.layers.size, 2);
  a.T.select('u1');
  a.T.disable();
  assert.equal(a.time.count(), 0, 'every timer is cleared');
  assert.equal(a.T.items.size, 0);
  assert.equal(a.map.layers.size, 0, 'and nothing is left on the map');
  assert.equal(a.T.popup, null);
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'disconnect').length, 1);
});

/* ================================================================ the link's words */

test('each close code gives its own fixed sentence, and none of them carries the bridge\'s words', () => {
  const a = connected();
  const codes = ['NO_CERT', 'CLIENT_CERT_EXPIRED', 'UNTRUSTED', 'SERVER_CERT_EXPIRED', 'NAME_MISMATCH', 'PIN_CHANGED', 'CLIENT_REJECTED',
    'NOT_TLS', 'REFUSED', 'NOT_FOUND', 'TIMEOUT', 'UNREACHABLE', 'RESET', 'CLOSED', 'BACKGROUND', 'FAILED'];
  const seen = new Set();
  for (const code of codes) {
    a.T.rt.link = 'closed'; a.T.rt.code = code;
    const t = a.T.statusText();
    assert.ok(t && /[.…]$/.test(t), code + ': a sentence, ' + t);
    assert.ok(!/secret|Error|ECONN|\/|\\/.test(t), code + ': nothing of the bridge in it (' + t + ')');
    seen.add(t);
  }
  assert.ok(seen.size >= 13, 'the codes are told apart');
  // and a code nobody knows is still a sentence, not the code
  a.T.closed({ state: 'closed', code: 'SOMETHING ELSE ENTIRELY' });
  assert.equal(a.T.rt.code, 'FAILED');
  assert.equal(a.T.statusText(), 'Connection failed. Retrying.');
});

test('the status says what is on screen, and what is still waiting on the user', () => {
  const a = connected({ conf: { self: true } });
  // the switch is on and the link is up, so it says what is missing - not what it "will" do when connected
  assert.equal(a.T.statusText(), 'Connected. Waiting for data… · Turn on My location to send your position');
  a.feed([contact('c1'), { uid: 'm1', type: 'b-m-p-s-m', item: { kind: 'marker', aff: null, lat: 0.1, lon: 0.1 } }]);
  a.MB.locate = { watchId: 1, fix: { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: a.time.get() } };
  assert.equal(a.T.statusText(), '1 contact · 1 markers and shapes · live · sending your position');
  a.T.conf().self = false;
  assert.equal(a.T.statusText(), '1 contact · 1 markers and shapes · live');
  // a certificate this device cannot encrypt says so
  a.T.cert = { client: { subject: 'user1', validTo: 0 }, ca: [], kept: false };
  assert.match(a.T.statusText(), / · This device cannot encrypt the certificate, so it is kept until the app closes$/);
  // off, offline, and with no address
  a.T.rt.on = false;
  assert.equal(a.T.statusText(), 'Off');
  a.T.rt.on = true;
  a.T.conf().host = '';
  assert.equal(a.T.statusText(), 'Enter the server\'s address.');
  a.T.conf().host = 'takserver.example:8089'; // (a server on this network or this machine is tried even then)
  a.ctx.navigator.onLine = false;
  assert.equal(a.T.statusText(), 'Offline');
});

test('reconnect: at once after a link that stood, then backing off, and never after a refusal to be fixed first', () => {
  const a = connected();
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => a.T.backoff(n)), [2000, 4000, 8000, 16000, 30000, 30000]);
  // a link that stood its ten seconds, delivered something and was closed: one second
  a.feed([contact('c1')]);
  a.time.set(a.time.get() + 10500);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  const first = a.time.pending().filter(x => !x.repeat);
  assert.equal(first.length, 1);
  assert.equal(first[0].at - a.time.get(), 1000);
  a.time.advance(1100);
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, 2, 'it asked again');
  // and then it backs off, with jitter inside a fifth of the wait
  for (let i = 1; i <= 4; i++) {
    a.T.rt.link = 'closed';
    a.T.closed({ state: 'closed', code: 'REFUSED' });
    const w = a.time.pending().filter(x => !x.repeat)[0].at - a.time.get();
    const want = a.T.backoff(i);
    assert.ok(w >= want * 0.8 - 1 && w <= want * 1.2 + 1, `wait ${w} for ${want}`);
    a.time.advance(w + 10);
  }
  // nothing is asked again for a refusal the user has to see to
  for (const code of ['NO_CERT', 'CLIENT_CERT_EXPIRED', 'UNTRUSTED', 'SERVER_CERT_EXPIRED', 'NAME_MISMATCH', 'PIN_CHANGED', 'CLIENT_REJECTED', 'NOT_TLS']) {
    const b = connected();
    const was = b.bridge.calls.filter(c => c[0] === 'connect').length;
    b.T.closed({ state: 'closed', code });
    assert.equal(b.time.pending().filter(x => !x.repeat).length, 0, code + ': no retry is waiting');
    b.time.advance(120000);
    assert.equal(b.bridge.calls.filter(c => c[0] === 'connect').length, was, code + ': and none was made');
  }
});

test('the link waits for the app to come back from the background, and for the network to come back', () => {
  const a = connected();
  const connects = () => a.bridge.calls.filter(c => c[0] === 'connect').length;
  a.doc.hidden = true; // the app really is away
  a.T.closed({ state: 'closed', code: 'BACKGROUND' });
  a.time.advance(120000);
  assert.equal(connects(), 1, 'nothing while the app is away');
  a.doc.hidden = false;
  a.doc.dispatch('visibilitychange');
  assert.equal(connects(), 2, 'and back when it is in front again');
  // the same code while the page is in front is a drop like any other: waiting for a return that already happened
  // would wait for ever
  a.bridge.status(a.T.rt.token, { state: 'open' });
  a.T.closed({ state: 'closed', code: 'BACKGROUND' });
  assert.equal(a.T.rt.waitVisible, false);
  a.time.advance(5000);
  assert.equal(connects(), 3, 'it tries again by itself');
  // the network gone, with a server out on the internet
  const b = connected({ conf: { host: 'takserver.example:8089' } });
  const tries = () => b.bridge.calls.filter(c => c[0] === 'connect').length;
  b.ctx.navigator.onLine = false;
  b.T.closed({ state: 'closed', code: 'RESET' });
  b.time.advance(120000);
  assert.equal(tries(), 1, 'nothing to reach while the device is offline');
  b.ctx.navigator.onLine = true;
  b.ctx.fire('online');
  assert.equal(tries(), 2, 'and it goes again the moment the network is back');
  // a server on this very machine is tried whatever the browser says about the network
  const c = load({ online: false, settings: { tak: { host: '127.0.0.1:8089', on: true } } });
  c.T.init();
  assert.equal(c.bridge.calls.filter(x => x[0] === 'connect').length, 1, 'it just tries');
  assert.match(c.T.statusText(), /Connecting to 127\.0\.0\.1:8089/);
});

test('connect answers the call; what came of it comes as a status event', async () => {
  const a = connected();
  const waits = () => a.time.pending().filter(x => !x.repeat).length;
  // nothing stored: the call is taken all the same, and the status event says what to do
  a.bridge.status(a.T.rt.token, { state: 'closed', code: 'NO_CERT' });
  assert.equal(a.T.statusText(), 'Import a connection package or a certificate first.');
  assert.equal(waits(), 0, 'and nothing is asked again');
  // a request the bridge refuses outright would be refused again the same way
  a.bridge.reply = { error: 'bad_request' };
  a.T.connect();
  await flush();
  assert.equal(a.T.rt.code, 'FAILED');
  assert.equal(waits(), 0);
  // anything else is tried again
  a.bridge.reply = { error: 'failed' };
  a.T.connect();
  await flush();
  assert.equal(waits(), 1);
  // and an expired certificate, whichever way it comes, stops there
  a.bridge.reply = { error: 'expired' };
  a.T.connect();
  await flush();
  assert.equal(a.T.rt.code, 'CLIENT_CERT_EXPIRED');
  assert.equal(waits(), 0);
});

test('a request the bridge refused outright leaves no link, and no promise of a retry', async () => {
  const a = load({ ids: ['takStatus', 'takCount'], settings: { tak: { host: '10.0.0.5:8089', on: true } } });
  a.T.init();
  a.bridge.reply = { error: 'bad_request' };
  a.T.connect();
  await flush();
  assert.equal(a.T.rt.code, 'FAILED');
  assert.equal(a.T.statusText(), 'Cannot connect to 10.0.0.5:8089. Check the address.', 'it names the address, and promises no retry');
  same(a.T.dot(), ['off', 'Cannot connect to 10.0.0.5:8089. Check the address.'], 'and the dot is not green');
  assert.equal(a.doc.ids.takStatus.classList.contains('err'), true, 'the status line reads as the error it is');
  assert.match(a.T.panelHtml('', 'all'), /class="dstatus err" id="takStatus"/);
  assert.equal(a.time.pending().filter(x => !x.repeat).length, 0, 'and nothing is waiting to be asked again');
  // a connection the user asks for is a link on its way again
  a.bridge.reply = null;
  a.T.again();
  await flush();
  assert.equal(a.T.rt.stopped, false);
  assert.equal(a.T.dot()[0], 'on');
  assert.equal(a.doc.ids.takStatus.classList.contains('err'), false);
});

test('a call that simply fails says one fixed sentence, and leaves nothing waiting', async () => {
  const a = connected();
  await flush();
  const last = () => a.said[a.said.length - 1];
  a.bridge.pkg = { error: 'failed' };
  await a.T.importPackage();
  assert.equal(last(), 'That did not work. Try it again.');
  a.T.certDialog();
  a.bridge.pick = { error: 'failed' };
  await a.T.pickCert('ca');
  assert.equal(last(), 'That did not work. Try it again.');
  const pw = a.T.password('client', true);
  pw.value = 'x';
  a.bridge.unlock = { error: 'failed' };
  await a.T.unlockCert('client');
  assert.equal(last(), 'That did not work. Try it again.');
  assert.equal(pw.value, '', 'and the password is gone either way');
  a.bridge.pinReply = { error: 'failed' };
  await a.T.checkCert();
  assert.equal(last(), 'That did not work. Try it again.');
  // after a restart the refused certificate is no longer in memory: it connects again instead of saying anything
  const was = a.bridge.calls.filter(c => c[0] === 'connect').length, said = a.said.length;
  a.bridge.pinReply = { error: 'nothing_to_confirm' };
  await a.T.checkCert();
  assert.equal(a.said.length, said);
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, was + 1);
  // and a state() that fails leaves the line as it reads with nothing stored
  a.bridge.state = () => Promise.reject(new Error('no'));
  await a.T.refreshCert();
  assert.equal(a.T.hasCert(), false);
  assert.match(a.T.panelHtml('', 'all'), /No certificate yet/);
});

/* ================================================================ sending */

test('with the send switches off, nothing at all is sent in a minute of running', () => {
  const a = connected({ mavlink: { vehicles: new Map([[1, { sysid: 1, lat: 1, lon: 2, gs: 5, alt: 100, seen: 0, gcs: false }]]), name: () => 'Drone 1', heading: () => 0, speed: ms => ms + ' m/s' },
    locate: { watchId: 1, fix: { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: 0 }, heading: { deg: 42 } } });
  a.feed([contact('c1')]);
  a.time.advance(60000);
  assert.deepEqual(a.bridge.sent, [], 'not one event');
  assert.deepEqual(a.bridge.pings, [], 'and no keepalive either');
  assert.equal(a.T.conf().uid, '', 'this device has no uid until it first sends');
});

test('own position goes out while its switch is on, and stops with it', () => {
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const a = connected({ conf: { self: true, selfEvery: 10, callsign: 'Rover' },
    locate: { watchId: 1, fix: { latlng: { lat: 1.5, lng: 2.5 }, accuracy: 7, at: start }, heading: { deg: 42 } } });
  a.time.advance(31000);
  assert.equal(a.bridge.sent.length, 3, 'one every 10 s');
  const o = a.bridge.sent[0].wire;
  assert.equal(o.uid, a.T.conf().uid);
  assert.match(a.T.conf().uid, /^GenGIS-[0-9a-f]{16}$/, 'a uid of its own, made at the first send');
  a.T.conf().self = false;
  a.T.applySend();
  const had = a.bridge.sent.length;
  a.time.advance(60000);
  assert.equal(a.bridge.sent.length, had, 'off: nothing more');
});

test('own position needs a fix, and never asks for one itself', () => {
  const a = connected({ conf: { self: true }, locate: {} });
  a.time.advance(60000);
  assert.deepEqual(a.bridge.sent, [], 'no fix, nothing sent');
  assert.ok(!/watchPosition|locate\.start|locate\.enable/.test(read('js/tak.js')), 'and the module never turns the location on');
  assert.match(a.T.statusText(), /Turn on My location to send your position/);
});

test('published drones: the vehicles that are seen now, at most twenty, one event each', () => {
  const vehicles = new Map();
  for (let i = 1; i <= 25; i++) vehicles.set(i, { sysid: i, lat: 1, lon: 2, gs: 5, alt: 120, seen: Date.UTC(2026, 11, 30, 12, 0, 0), gcs: false });
  vehicles.set(90, { sysid: 90, lat: 1, lon: 2, gs: 0, alt: 0, seen: Date.UTC(2026, 11, 30, 12, 0, 0), gcs: true }); // a ground station
  vehicles.set(91, { sysid: 91, lat: null, lon: null, gs: 0, seen: Date.UTC(2026, 11, 30, 12, 0, 0), gcs: false });  // no position
  vehicles.set(92, { sysid: 92, lat: 1, lon: 2, gs: 0, seen: 0, gcs: false });                                        // not heard from lately
  const a = connected({ conf: { mav: true }, mavlink: { vehicles, name: () => 'Drone', heading: () => 90, speed: ms => ms + ' m/s' } });
  a.time.advance(1000);
  assert.equal(a.bridge.sent.length, 20, 'the cap, and nothing that has no position or is old or is a ground station');
  const uids = a.bridge.sent.map(s => s.wire.uid);
  assert.equal(new Set(uids).size, 20, 'one uid each');
  assert.ok(uids.every(u => u.startsWith(a.T.conf().uid + '.mav.')), 'under this device\'s own uid: ' + uids[0]);
});

test('sending an object: the toast says what happened, and never claims it was delivered', async () => {
  const a = connected();
  const layer = { mb: { id: 'f1', type: 'marker' } };
  assert.equal(await a.T.sendFeature(layer), true);
  assert.deepEqual(a.said, ['Sent to TAK']);
  assert.equal(a.bridge.sent.length, 1);
  assert.ok(a.T.rt.mine.has('GenGIS-P1-f1'), 'its uid is remembered, so the echo is not drawn');
  // removal
  assert.equal(await a.T.removeFeature(layer), true);
  assert.deepEqual(a.said[1], 'Removal sent to TAK');
  assert.equal(a.bridge.sent[1].wire.type, 't-x-d-d');
  // the server is busy, or the link is gone
  a.bridge.sendReply = { error: 'rate' };
  assert.equal(await a.T.sendFeature(layer), false);
  assert.equal(a.said[2], 'Not sent: too many at once');
  a.bridge.sendReply = { error: 'closed' };
  assert.equal(await a.T.sendFeature(layer), false);
  assert.equal(a.said[3], 'Not sent: not connected');
  a.bridge.sendReply = { error: 'too_large' };
  assert.equal(await a.T.removeFeature(layer), false);
  assert.equal(a.said[4], 'Not sent: it is too large for TAK');
  // and a picture is not sent at all
  a.bridge.sendReply = null;
  assert.equal(await a.T.sendFeature({ mb: { id: 'p1', type: 'svg' } }), false);
  assert.equal(a.said[5], 'Pictures cannot be sent to TAK.');
  assert.equal(a.T.rt.sent, 2);
  assert.equal(a.T.rt.refused, 3);
});

test('nothing is sent while the link is not open', async () => {
  const a = connected();
  a.T.closed({ state: 'closed', code: 'RESET' });
  assert.equal(await a.T.sendFeature({ mb: { id: 'f1', type: 'marker' } }), false);
  assert.deepEqual(a.bridge.sent, []);
  assert.deepEqual(a.said, ['Not sent: not connected']);
});

test('an object keeps the uid and type it came from TAK with', async () => {
  const a = connected();
  const layer = { mb: { id: 'f9', type: 'marker', tak: { uid: 'ATAK-7', type: 'b-m-p-s-m' } } };
  await a.T.sendFeature(layer);
  assert.equal(a.bridge.sent[0].wire.uid, 'ATAK-7');
  await a.T.removeFeature(layer);
  assert.equal(a.bridge.sent[1].wire.uid, 'ATAK-7');
});

test('the keep-alive ping is sent only while its switch is on, and set again on each new connection', () => {
  const a = connected();
  assert.deepEqual(a.bridge.pings, [], 'off by default: a ping is a message');
  a.T.conf().ping = true;
  a.bridge.status(a.T.rt.token, { state: 'open' });
  assert.deepEqual(a.bridge.pings, [true]);
});

/* ================================================================ on an object */

test('Properties and the context menu offer TAK only while a server is connected', () => {
  const a = connected();
  const layer = { mb: { id: 'f1', type: 'marker' } };
  const node = a.T.propsNode(layer);
  assert.ok(node, 'a row while connected');
  assert.match(node.innerHTML, /data-tak="send"[\s\S]*Send to TAK/);
  assert.match(node.innerHTML, /data-tak="remove"[\s\S]*Remove from TAK/);
  assert.match(node.innerHTML, /<svg/, 'each button leads with an icon');
  assert.match(node.innerHTML, /class="note tak-sent" hidden/, 'nothing sent yet');
  const items = a.T.menuItems(layer);
  same(items.map(i => i.label || 'sep'), ['sep', 'Send to TAK', 'Remove from TAK']);
  assert.ok(items.every(i => !i.icon), 'a context menu item has no icon');
  // a picture says why there is nothing to press
  assert.match(a.T.propsNode({ mb: { id: 'p', type: 'svg' } }).innerHTML, /Pictures cannot be sent to TAK\./);
  same(a.T.menuItems({ mb: { id: 'p', type: 'svg' } }), []);
  // not connected: nothing at all
  a.T.closed({ state: 'closed', code: 'RESET' });
  assert.equal(a.T.propsNode(layer), null);
  same(a.T.menuItems(layer), []);
});

test('an item copied into the project is an ordinary object that remembers where it came from', () => {
  const a = connected();
  a.feed([contact('ATAK-3', { name: 'Bravo' })]);
  a.T.select('ATAK-3');
  a.T.popup.getContent().dispatch('click', { target: { closest: sel => (sel === '[data-tak-copy]' ? {} : null) } });
  assert.equal(a.MB.restored.length, 1);
  same(a.MB.restored[0].tak, { uid: 'ATAK-3', type: 'a-f-G-U-C' });
  assert.equal(a.MB.restored[0].layerId, 'L1', 'in the active layer');
  assert.deepEqual(a.MB.commits, ['copy from TAK'], 'one undo step');
  assert.deepEqual(a.said, ['Copied into the project']);
});

/* ================================================================ the certificate */

test('the certificate dialog shows what is stored and uses a password once', async () => {
  const a = connected();
  await flush();
  a.T.certDialog();
  const d = a.T._dlg;
  assert.ok(d.wired, 'Esc, the backdrop and Tab are the app\'s own dialog behavior');
  assert.ok(d.opened);
  assert.match(d.innerHTML, /TAK certificate/);
  // the file kinds are a span of their own: the heading around them is drawn in capitals, and ".P12" is no extension
  assert.match(d.innerHTML, /Your certificate <span class="kinds">\(\.p12\)<\/span>/, 'a .p12: the Android picker takes no PEM there');
  assert.match(d.innerHTML, /Server CA <span class="kinds">\(\.p12, \.pem, \.crt\)<\/span>/);
  assert.match(read('css/app.css'), /\.tak-box \.tak-cert-row h3 \.kinds \{ text-transform: none;/, 'and they keep their own letters');
  assert.match(d.innerHTML, /type="password"/);
  assert.match(d.innerHTML, /autocomplete="off"/);
  assert.match(d.innerHTML, /Choose file/);
  assert.match(d.innerHTML, /data-act="close"[^>]*>[\s\S]*?Done/, 'Done closes it the way every dialog closes');
  assert.equal(d.querySelector('.tak-cert-row[data-kind="client"]').querySelector('[data-sum]').textContent, 'user1 · until 2027-12-30');
  // a file that needs a password: the box appears, the password crosses once and is cleared
  a.bridge.pick = { needPassword: true };
  await a.T.pickCert('client');
  const pw = d.querySelector('.tak-cert-row[data-kind="client"]').querySelector('[data-pw]');
  assert.equal(pw.hidden, false);
  pw.querySelector('input').value = 'atakatak';
  await a.T.unlockCert('client');
  assert.deepEqual(a.bridge.passwords, ['atakatak']);
  assert.equal(pw.querySelector('input').value, '', 'and is kept nowhere');
  assert.equal(pw.hidden, true);
  // Enter in the password box does the same as the Unlock button
  a.bridge.passwords.length = 0;
  a.bridge.pick = { needPassword: true };
  await a.T.pickCert('ca');
  const caPw = d.querySelector('.tak-cert-row[data-kind="ca"]').querySelector('[data-pw]').querySelector('input');
  caPw.value = 'atakatak';
  caPw.matches = sel => sel === 'input[type="password"]';
  caPw.closest = sel => (sel === '.tak-cert-row' ? { dataset: { kind: 'ca' } } : null);
  d.dispatch('keydown', { key: 'Enter', target: caPw });
  await flush();
  assert.deepEqual(a.bridge.passwords, ['atakatak']);
  // a wrong password says so in words of our own, and the box stays to try again
  a.bridge.pick = { needPassword: true };
  await a.T.pickCert('client');
  a.bridge.unlock = { error: 'bad_password' };
  pw.querySelector('input').value = 'nope';
  await a.T.unlockCert('client');
  assert.equal(a.said[a.said.length - 1], 'That password did not open the file.');
  assert.equal(pw.hidden, false, 'the box stays: the next try is a keystroke away');
  // the file is being read already (a password of a moment ago is still being tried): its own words, box kept
  a.bridge.unlock = { error: 'busy' };
  pw.querySelector('input').value = 'again';
  await a.T.unlockCert('client');
  assert.equal(a.said[a.said.length - 1], 'That file is still being read. Try again in a moment.');
  assert.equal(pw.hidden, false);
  // the file is no longer held (it timed out, or too many wrong passwords): the box goes, and it says what to do
  a.bridge.unlock = { error: 'gone' };
  pw.querySelector('input').value = 'nope';
  await a.T.unlockCert('client');
  assert.equal(a.said[a.said.length - 1], 'Choose the file again.');
  assert.equal(pw.hidden, true);
});

test('Forget asks first, closes the link and leaves nothing stored', async () => {
  const a = connected();
  await flush();
  const asked = [];
  a.MB.ask = (m, yes, no, o) => { asked.push([m, yes, o && o.danger]); return Promise.resolve(true); };
  await a.T.forget();
  await flush();
  assert.deepEqual(asked, [['Forget the certificate and this server\'s fingerprint?', 'Forget', true]]);
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'forget').length, 1);
  assert.equal(a.T.hasCert(), false);
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'disconnect').length, 1, 'the link is closed');
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, 2, 'and asked again, so the status says what is missing');
  assert.equal(a.T.conf().uid, '', 'and the device uid is gone: the next send makes a new one');
  // and a no leaves everything as it was
  a.MB.ask = () => Promise.resolve(false);
  a.bridge.state_ = { client: { subject: 'user1', validTo: 0 }, ca: [], kept: true };
  await a.T.refreshCert();
  await a.T.forget();
  assert.equal(a.bridge.calls.filter(c => c[0] === 'forget').length, 1);
});

test('importing a connection package fills in the address and connects again', async () => {
  const a = connected();
  a.bridge.pkg = { ok: true, host: '192.168.9.9', port: 8090, name: 'Trial', state: { client: { subject: 'user2', validTo: Date.UTC(2028, 0, 1) }, ca: [], kept: true } };
  const was = a.bridge.calls.filter(c => c[0] === 'connect').length;
  await a.T.importPackage();
  assert.equal(a.T.conf().host, '192.168.9.9:8090');
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, was + 1);
  assert.match(a.T.panelHtml('', 'all'), /Certificate: user2/);
  // a cancel says nothing and changes nothing
  a.bridge.pkg = { canceled: true };
  const said = a.said.length;
  await a.T.importPackage();
  assert.equal(a.said.length, said);
  assert.equal(a.T.conf().host, '192.168.9.9:8090');
  // and a package that is not a TLS one says why, in our words
  a.bridge.pkg = { error: 'not_tls' };
  await a.T.importPackage();
  assert.match(a.said[a.said.length - 1], /does not connect over TLS/);
});

test('the fingerprint is confirmed by native code, never by the page', async () => {
  const a = connected();
  a.T.closed({ state: 'closed', code: 'NAME_MISMATCH', peer: { subject: 'takserver', fingerprint: 'AA:BB' } });
  const was = a.bridge.calls.filter(c => c[0] === 'connect').length;
  await a.T.checkCert();
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'confirmPin'), [['confirmPin', '10.0.0.5', 8089]]);
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, was + 1, 'then it tries again');
  // nothing in the page pins anything itself
  const src = read('js/tak.js');
  assert.ok(!/rejectUnauthorized|fingerprint\s*=|pins\[/.test(src), 'no pinning in the page');
});

/* ================================================================ the panel's wiring */

test('the panel\'s boxes and switches reach the settings, and the file chooser is outside the panel', () => {
  const a = connected();
  const panel = el('div'), stubs = {};
  const add = (sel, tag) => { const s = el(tag || 'div'); stubs[sel] = s; return s; };
  panel.querySelector = sel => stubs[sel] || null;
  const item = add('#takItem'), host = el('input'), cb = el('input');
  host.value = '10.0.0.9:8089';
  item.querySelector = sel => (sel === '.tak-host' ? host : (sel === '[data-act="tak-toggle"]' ? cb : null));
  const src = add('#takSource');
  const labels = add('#takLabels', 'input'), shapes = add('#takShapes', 'input'), self = add('#takSelf', 'input');
  const mav = add('#takMav', 'input'), ping = add('#takPing', 'input'), call = add('#takCallsign', 'input');
  const team = add('#takTeam', 'select'), role = add('#takRole', 'select'), fields = add('#takSelfFields');
  a.T.bindPanel(panel);
  labels.checked = false; labels.dispatch('change');
  assert.equal(a.T.conf().labels, false);
  shapes.checked = false; shapes.dispatch('change');
  assert.equal(a.T.conf().shapes, false);
  self.checked = true; self.dispatch('change');
  assert.equal(a.T.conf().self, true);
  assert.equal(fields.hidden, false, 'the callsign, team and role appear with it');
  mav.checked = true; mav.dispatch('change');
  assert.equal(a.T.conf().mav, true);
  ping.checked = true; ping.dispatch('change');
  assert.deepEqual(a.bridge.pings, [true]);
  call.value = HOSTILE + 'x'.repeat(200); call.dispatch('change');
  assert.equal(a.T.conf().callsign.length, 96, 'a callsign is cut to the limit as it is typed');
  team.value = 'Red'; team.dispatch('change');
  assert.equal(a.T.conf().team, 'Red');
  team.value = 'Rainbow'; team.dispatch('change');
  assert.equal(a.T.conf().team, 'Red', 'a team that is not on the list is not kept');
  role.value = 'Medic'; role.dispatch('change');
  assert.equal(a.T.conf().role, 'Medic');
  // Enter in the address box connects to what was typed
  const was = a.bridge.calls.filter(c => c[0] === 'connect').length;
  host.value = '10.0.0.44:8089';
  host.dispatch('keydown', { key: 'Enter' });
  assert.equal(a.T.conf().host, '10.0.0.44:8089');
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, was + 1);
  assert.equal(host.focused, false, 'and the keyboard is let go of');
  // the Files buttons: the chooser is made outside the panel, which is drawn anew while it is open
  src.dispatch('click', { target: { closest: sel => (sel === '[data-act]' ? { dataset: { act: 'tak-open' } } : null) } });
  assert.ok(a.T._input, 'one file input for the page');
  assert.equal(a.T._input.hidden, true);
  assert.equal(a.T._input.parentNode, a.doc.body);
  assert.match(a.T._input.accept, /\.cot/);
});

test('an address typed in the panel is kept, and a bad one is not connected to', () => {
  const a = load({ settings: { tak: {} } });
  a.T.init();
  a.T.setHost('nonsense::::');
  assert.equal(a.T.conf().host, 'nonsense::::');
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, 0);
  a.T.setHost('10.0.0.7');
  a.T.enable(true);
  assert.deepEqual(a.bridge.calls.filter(c => c[0] === 'connect')[0].slice(2), ['10.0.0.7', 8089], 'the default port');
  same(a.T.parseAddr('[2001:db8::1]:9000'), { host: '2001:db8::1', port: 9000 });
  assert.equal(a.T.parseAddr('10.0.0.1:99999'), null);
});

/* ================================================================ the picture's cost, and what it may cover */

test('an address the link itself could not use is no address here either', () => {
  // The native links take `net.isIP(host) || HOSTNAME.test(host)` and nothing else (electron/tak.js: validate,
  // TakPlugin.java). The page holds to the same grammar, so what they would refuse is asked about here instead.
  const a = load();
  const p = v => a.T.parseAddr(v, 8089);
  for (const good of ['192.168.1.20:8089', 'takserver', 'tak.example.com', 'TAK-Server.example.com:1', '10.0.0.5',
    '[::1]:8089', '[::]', '[2001:db8::1]:8089', '[::ffff:192.168.0.1]', 'ssl://takserver:8089/']) {
    assert.ok(p(good), JSON.stringify(good) + ' is an address');
  }
  for (const bad of ['', '   ', 'tak.example.com.', 'tak..example.com', '-tak.example.com', 'tak-.example.com:8089',
    '1.2.3.4.', '[1:2]:8089', '[::1::2]', '[fe80::1%eth0]', 'tak server', 'tak.example.com:0', 'tak.example.com:70000',
    'x'.repeat(254), 'tak.' + 'y'.repeat(64) + '.com']) {
    assert.equal(p(bad), null, JSON.stringify(bad) + ' is no address');
  }
  // and the panel asks for one rather than letting a connection be refused for a reason nobody can see
  const b = load({ settings: { tak: { host: 'tak..example.com', on: true } } });
  b.T.init();
  assert.equal(b.T.statusText(), 'Enter the server\'s address.');
  assert.equal(b.bridge.calls.filter(c => c[0] === 'connect').length, 0, 'and nothing is asked of the link');
});

test('an address taken out of the box leaves no red from the one before it', async () => {
  const a = load({ ids: ['takStatus', 'takCount'], settings: { tak: { host: '10.0.0.5:8089', on: true } } });
  a.T.init();
  a.bridge.reply = { error: 'bad_request' };
  a.T.connect();
  await flush();
  assert.equal(a.T.halted(), true, 'the refusal stands while the address does');
  assert.equal(a.T.statusText(), 'Cannot connect to 10.0.0.5:8089. Check the address.');
  a.bridge.reply = null;
  a.T.setHost(''); // the box is cleared
  assert.equal(a.T.statusText(), 'Enter the server\'s address.');
  assert.equal(a.T.halted(), false, 'and nothing of the refusal is left');
  assert.equal(a.doc.ids.takStatus.classList.contains('err'), false);
  // ...and a good address is simply tried
  a.T.setHost('10.0.0.6:8089');
  await flush();
  assert.match(a.T.statusText(), /^Connecting to 10\.0\.0\.6:8089/);
});

test('a TAK shape is filled to look at, but only its outline is a click: the objects under it stay reachable', () => {
  const a = connected();
  a.feed([
    { uid: 's1', type: 'u-d-f', item: { kind: 'polygon', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.2], [0.2, 0.2]] } },
    { uid: 's2', type: 'u-d-c-c', item: { kind: 'circle', aff: 'f', lat: 0.1, lon: 0.1, radius: 500 } }
  ]);
  assert.equal(a.T.items.get('s1').shape.options.hitStroke, true);
  assert.equal(a.T.items.get('s2').shape.options.hitStroke, true);
  // a shape the event says is not filled keeps its empty fill (MB.cot gives fillOpacity 0 for it)
  a.feed([{ uid: 's3', type: 'u-d-f', item: { kind: 'polygon', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.2], [0.2, 0.2]], fillOpacity: 0 } }]);
  assert.equal(a.T.items.get('s3').shape.options.fillOpacity, 0);
  // and the kit knows the option: a filled shape made with it is hit on its ink only (tests/mapkitdraw.test.js)
  assert.match(read('js/mapkit/draw.js'), /const area = layer\.options\.fill && layer\.options\.hitStroke !== true;/);
});

test('an idle picture costs nothing: a shape is given its geometry again only when a report changed it', () => {
  const a = connected();
  a.feed([{ uid: 's1', type: 'u-d-f', item: { kind: 'polygon', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.2], [0.2, 0.2]] } },
    contact('c1', { name: 'Alpha' })]);
  const shape = a.T.items.get('s1').shape, marker = a.T.items.get('c1').marker;
  let geom = 0, moved = 0;
  const setLatLngs = shape.setLatLngs.bind(shape);
  shape.setLatLngs = l => { geom++; return setLatLngs(l); };
  const setLatLng = marker.setLatLng.bind(marker);
  marker.setLatLng = l => { moved++; return setLatLng(l); };
  a.time.advance(10000);
  assert.deepEqual([geom, moved], [0, 0], 'ten idle seconds, nothing drawn again');
  assert.equal(a.T.dirty, false);
  // a new report draws it once
  a.feed([{ uid: 's1', type: 'u-d-f', item: { kind: 'polygon', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.3], [0.3, 0.3]] } },
    contact('c1', { name: 'Alpha', lat: 0.2 })]);
  assert.deepEqual([geom, moved], [1, 1]);
  // and the second in which it fades is drawn again, that one time
  a.time.set(a.time.get() + 290000);
  a.T.expire();
  assert.equal(a.T.dirty, true, 'it fades, so it is drawn again');
  a.T.dirty = false;
  a.T.render();
  a.T.expire();
  assert.equal(a.T.dirty, false, 'and then nothing more');
});

test('the store is bounded in bytes as well as in items: what is kept of an event is cut to what is used', () => {
  const a = connected();
  const long = 'x'.repeat(50000), attrs = {};
  for (let i = 0; i < 60; i++) attrs['field ' + i] = long;
  a.feed([contact('u0', { name: long, remarks: long, team: long, role: long, attrs, lat: 0.1, lon: 0.1 })]);
  const rec = a.T.items.get('u0').item;
  assert.equal(rec.remarks.length, 4096, 'the remarks are kept whole, so a copy into the project loses nothing');
  assert.equal(Object.keys(rec.attrs).length, 40, 'at most forty fields');
  assert.equal(rec.attrs['field 0'].length, 1000, 'each cut to 1,000 characters');
  a.T.select('u0');
  assert.ok(a.T.popup.getContent().querySelector('.mb-datatable').innerHTML.length < 3000, 'the popup shows the first 500');
  assert.equal(rec.name.length, 96);
  assert.deepEqual([rec.team.length, rec.role.length], [32, 32]);
  assert.ok(rec.bytes > 0 && rec.bytes < 120000, 'and the record knows its own rough size: ' + rec.bytes);
  assert.equal(a.T.rt.bytes, rec.bytes);
  // what is kept is what a copy into the project gets, and nothing of the event's own text behind it
  a.T.copyToProject('u0');
  assert.equal(a.MB.restored[0].name.length, 96);
  // the budget: once what is kept comes to it, items give way even with the count far below the cap
  for (let i = 1; i <= 40; i++) a.feed([contact('u' + i, { name: 'C' + i, lat: 0.1, lon: 0.1 })]);
  assert.equal(a.T.items.size, 41);
  a.T.rt.bytes = 30 * 1024 * 1024; // as if those were 30 MB of picture
  a.feed([contact('last', { name: 'Z', lat: 0.1, lon: 0.1 })]);
  assert.ok(a.T.items.size < 41, 'the oldest gave way: ' + a.T.items.size);
  assert.ok(a.T.items.has('last'));
  // reports of uids that are already there fill the store as surely as new ones do
  a.T.rt.bytes = 30 * 1024 * 1024;
  a.feed([contact('last', { name: 'Z2', lat: 0.1, lon: 0.1 })]);
  assert.ok(a.T.items.size <= 2, 'an update at the budget makes room too: ' + a.T.items.size);
  // and the bytes are given back as items go
  a.feed([contact('last', { name: 'Z3', lat: 0.1, lon: 0.1 })]);
  const was = a.T.rt.bytes;
  a.T.remove('last');
  assert.ok(a.T.rt.bytes < was);
  a.T.disable();
  assert.equal(a.T.rt.bytes, 0);
});

test('an event that says nothing about its altitude, course or speed does not read as zero', () => {
  const a = connected();
  a.feed([contact('c1', { name: 'Alpha', hae: null, course: null, speed: null })]);
  const it = a.T.items.get('c1').item;
  assert.deepEqual([it.hae, it.course, it.speed], [null, null, null]);
  a.T.select('c1');
  const rows = a.T.popup.getContent().querySelector('.mb-datatable').innerHTML;
  for (const gone of ['Altitude', 'Course', 'Speed']) assert.ok(!rows.includes('<td>' + gone + '</td>'), gone + ' is not shown as 0');
  assert.equal(a.T.items.get('c1').marker.getElement().firstChild.hidden, true, 'and no course arrow');
  // what it does say is kept
  a.feed([contact('c1', { name: 'Alpha', hae: 120.4, course: 90.5, speed: 4.2 })]);
  const it2 = a.T.items.get('c1').item;
  assert.deepEqual([it2.hae, it2.course, it2.speed], [120.4, 90.5, 4.2]);
  assert.match(a.T.popup.getContent().querySelector('.mb-datatable').innerHTML, /<td>120 m HAE<\/td>/);
});

test('one item the map cannot take is dropped, and the ones after it are still drawn', () => {
  const a = connected();
  const good = a.kit.polygon;
  a.kit.polygon = (lls, o) => { if (lls && lls.bad) throw new Error('engine'); return good(lls, o); };
  const bad = [[0, 0], [0, 0.1], [0.1, 0.1]];
  bad.bad = true;
  a.bridge.events(a.T.rt.token, [
    JSON.stringify({ uid: 'bad', type: 'u-d-f', item: { kind: 'polygon', aff: 'f', lat: 0.1, lon: 0.1, latlngs: [[0, 0], [0, 0.1], [0.1, 0.1]] } }),
    JSON.stringify(contact('c1', { name: 'Alpha' }))
  ], 0);
  a.T.items.get('bad').item.latlngs = bad;
  assert.doesNotThrow(() => a.T.render());
  assert.ok(!a.T.items.has('bad'), 'the one that threw is gone');
  assert.ok(a.T.items.get('c1').marker, 'the contact after it is drawn');
  assert.ok(a.T.rt.bad > 0, 'and it is counted');
});

test('no table in the module is read through a name every object has', () => {
  const a = connected();
  // an affiliation, a close code and an error code of "constructor" or "__proto__" find nothing at all
  a.feed([contact('p1', { aff: 'constructor', name: 'X' }), contact('p2', { aff: '__proto__', name: 'Y' })]);
  assert.match(a.T.items.get('p1').marker.options.icon.className, /mb-tak-u$/);
  assert.match(a.T.items.get('p2').marker.options.icon.className, /mb-tak-u$/);
  a.T.select('p1');
  assert.match(a.T.popup.getContent().querySelector('.mb-popup-title').innerHTML, /Unknown/);
  assert.doesNotThrow(() => a.T.closed({ state: 'closed', code: '__proto__' }));
  assert.equal(a.T.statusText(), 'Connection failed. Retrying.');
  assert.equal(a.T.notSent('constructor'), 'Not sent: not connected');
});

/* ================================================================ what goes out under whose name */

test('an object copied from a contact is sent as this device\'s own, so the teammate is not overwritten', async () => {
  const a = connected();
  a.feed([contact('ANDROID-1', { name: 'ALPHA' })]);
  a.T.copyToProject('ANDROID-1');
  const copied = a.MB.restored[0];
  same(copied.tak, { uid: 'ANDROID-1', type: 'a-f-G-U-C' });
  const layer = { mb: { id: 'f1', type: 'marker', tak: copied.tak } };
  await a.T.sendFeature(layer);
  assert.equal(a.bridge.sent[0].wire.uid, 'GenGIS-P1-f1', 'under our own uid, with the contact\'s type kept');
  assert.equal(a.bridge.sent[0].wire.type, 'a-f-G-U-C');
  // so the live contact is still the teammate's, and goes on moving
  a.feed([contact('ANDROID-1', { name: 'ALPHA', lat: 0.5 })]);
  assert.equal(a.T.items.get('ANDROID-1').item.lat, 0.5);
  assert.ok(a.T.items.get('ANDROID-1').marker);
  // removing it names the same uid the send used
  await a.T.removeFeature(layer);
  assert.equal(a.bridge.sent[1].wire.uid, 'GenGIS-P1-f1');
  // a marker or a shape keeps the uid it came with: sending it again changes that same object everywhere
  const mark = { mb: { id: 'f2', type: 'marker', tak: { uid: 'ATAK-7', type: 'b-m-p-s-m' } } };
  await a.T.sendFeature(mark);
  assert.equal(a.bridge.sent[2].wire.uid, 'ATAK-7');
});

test('an object TAK has no shape for is not offered a send or a remove', async () => {
  const a = connected();
  const odd = { mb: { id: 'f3', type: 'line' } };
  a.MB.serializeFeature = layer => ({ id: layer.mb.id, type: layer.mb.type, nothing: true });
  assert.deepEqual(a.T.menuItems(odd).length, 0);
  assert.match(a.T.propsNode(odd).innerHTML, /This object cannot be sent to TAK\./);
  assert.equal(await a.T.removeFeature(odd), false);
  assert.deepEqual(a.bridge.sent, []);
  assert.equal(a.said.pop(), 'This object cannot be sent to TAK.');
});

test('a sent uid is ours from the moment it is sent, and no longer when the server refused it', async () => {
  const a = connected();
  const layer = { mb: { id: 'f1', type: 'marker' } };
  let during = null;
  a.bridge.send = () => { during = a.T.rt.mine.has('GenGIS-P1-f1'); return Promise.resolve({ ok: true }); };
  await a.T.sendFeature(layer);
  assert.equal(during, true, 'an echo that arrives before the reply is not drawn as somebody else\'s');
  a.T.rt.mine.delete('GenGIS-P1-f1');
  a.bridge.send = () => Promise.resolve({ error: 'rate' });
  await a.T.sendFeature(layer);
  assert.equal(a.T.rt.mine.has('GenGIS-P1-f1'), false, 'and nothing was sent after all, so the uid is not ours');
});

test('a device standing still keeps sending the fix it has, and says how old it is', () => {
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  // the location is on and gave one fix two minutes ago: a device that does not move is given no other
  const a = connected({ conf: { self: true, selfEvery: 10 }, locate: { watchId: 1, fix: { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: start - 120000 } } });
  a.time.advance(11000);
  assert.equal(a.bridge.sent.length, 1, 'it still goes: the contact must not go stale on the server');
  const remarks = a.bridge.sent[0].wire.remarks;
  assert.match(remarks, /^Position 2 min old$/, 'with its real age: ' + remarks);
  assert.match(a.T.statusText(), /sending your position/);
  assert.ok(!a.T.statusText().includes('Turn on My location'), 'and no hint about a location that is on');
  // a fix of this minute says nothing about its age
  a.MB.locate.fix = { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: a.time.get() };
  a.time.advance(11000);
  assert.equal(a.bridge.sent[1].wire.remarks, '');
  // a quarter of an hour without one: nothing is sent, and the status says what is going on
  a.MB.locate.fix = { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: a.time.get() - 16 * 60000 };
  const had = a.bridge.sent.length;
  a.time.advance(31000);
  assert.equal(a.bridge.sent.length, had, 'that is no position any more');
  assert.match(a.T.statusText(), / · waiting for a current position$/);
  // and with the location switched off, it says what to do about it
  a.MB.locate.watchId = null;
  assert.match(a.T.statusText(), / · Turn on My location to send your position$/);
});

/* ================================================================ saying what is going on */

test('what this device sends is plain in the note, the status and the dot, folded or not', () => {
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const a = connected({ conf: { self: true, mav: true },
    locate: { watchId: 1, fix: { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: start } },
    mavlink: { vehicles: new Map([[1, { sysid: 1, lat: 1, lon: 2, gs: 5, alt: 100, seen: start, gcs: false }]]), name: () => 'Drone 1', heading: () => 0, speed: ms => ms + ' m/s' } });
  assert.match(a.T.panelHtml('', 'all'), /This device is sending your position and publishing drones\./);
  assert.match(a.T.statusText(), / · sending your position and publishing drones/);
  assert.match(a.T.dot()[1], / · sending your position and publishing drones$/, 'the dot says it too, for a folded block');
  // what is switched on but not going out says so, rather than claiming to be sending
  a.T.closed({ state: 'closed', code: 'RESET' });
  assert.match(a.T.panelHtml('', 'all'), /This device will send your position and publish drones when connected\./);
  assert.match(a.T.dot()[1], /will send your position and publish drones when connected/);
  a.T.connect();
  a.bridge.status(a.T.rt.token, { state: 'open' });
  a.MB.mavlink.vehicles.clear();
  // connected, and one of the two has nothing to send: it says what is missing, never "will ... when connected"
  assert.match(a.T.panelHtml('', 'all'), /This device is sending your position\. No drone heard yet\./);
  assert.match(a.T.statusText(), / · sending your position · no drone heard yet$/);
  assert.match(a.T.dot()[1], / · sending your position · no drone heard yet$/);
  assert.ok(!a.T.panelHtml('', 'all').includes('when connected'), 'nothing says "when connected" while it is');
  // connected with the location off: the hint, and nothing about what it "will" do
  a.MB.locate = {};
  assert.match(a.T.panelHtml('', 'all'), /Turn on My location to send your position\. No drone heard yet\./);
  assert.ok(!a.T.statusText().includes('when connected'));
  a.MB.locate = { watchId: 1, fix: null };
  assert.match(a.T.statusText(), / · waiting for a current position · no drone heard yet$/);
  a.MB.locate = { watchId: 1, fix: { latlng: { lat: 1, lng: 2 }, accuracy: 5, at: a.time.get() } };
  a.T.conf().mav = false;
  assert.match(a.T.panelHtml('', 'all'), /This device is sending your position\./);
  a.T.conf().self = false;
  assert.match(a.T.panelHtml('', 'all'), /Nothing is sent until you send it\./);
  // the keep-alive ping is the one thing that goes out without an action, so the note names it
  a.T.conf().ping = true;
  assert.match(a.T.panelHtml('', 'all'), /Nothing is sent until you send it, apart from the keep-alive ping\./);
});

test('a server that closes the connection the moment it opens says so, rather than "reconnecting" for ever', () => {
  const a = connected();
  const open = () => { a.T.rt.token = a.T.rt.token || 1; a.T.linkStatus({ state: 'open' }); };
  for (let i = 1; i <= 3; i++) {
    open();
    a.time.set(a.time.get() + 500); // gone again in half a second, with nothing delivered
    a.T.closed({ state: 'closed', code: 'CLOSED' });
    if (i < 3) assert.equal(a.T.statusText(), 'Connection closed. Reconnecting.', 'the first two say the usual');
  }
  assert.equal(a.T.statusText(), 'The server closes the connection right away. It may not accept your certificate.');
  assert.ok(a.time.pending().filter(x => !x.repeat).length === 1, 'and it still backs off and tries again');
  // a link that delivers something, or stands for ten seconds, puts the count back
  open();
  a.feed([contact('c1')]);
  a.time.set(a.time.get() + 500);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  assert.equal(a.T.rt.quick, 0);
  assert.equal(a.T.statusText(), 'Connection closed. Reconnecting.');
  open();
  a.time.set(a.time.get() + 11000);
  a.T.closed({ state: 'closed', code: 'RESET' });
  assert.equal(a.T.rt.quick, 0, 'ten seconds up is a link that worked');
});

test('however a server behaves, the page never asks for ten connections in ten seconds', () => {
  const a = connected();
  const at = [];
  a.bridge.connect = () => { at.push(a.time.get()); return Promise.resolve({ ok: true }); };
  // a server that opens, hands over one event and drops the link, over and over, for two minutes
  const end = a.time.get() + 120000;
  for (let i = 0; i < 300 && a.time.get() < end; i++) {
    a.T.linkStatus({ state: 'open' });
    a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]);
    a.time.set(a.time.get() + 200);
    a.T.closed({ state: 'closed', code: 'CLOSED' });
    a.time.advance(1200);
    if (!a.T.rt.token) a.time.advance(31000); // waiting out a backoff
  }
  const most = at.reduce((n, t) => Math.max(n, at.filter(x => x >= t && x < t + 10000).length), 0);
  assert.ok(most <= 6, 'at most a handful in any ten seconds, never the native limit: ' + most);
  assert.ok(at.length > 3, 'and it does keep trying: ' + at.length);
  // a link that stood a full minute may come straight back again
  a.T.rt.fast = 3;
  a.T.linkStatus({ state: 'open' });
  a.time.set(a.time.get() + 61000);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  assert.equal(a.time.pending().filter(x => !x.repeat)[0].at - a.time.get(), 1000);
});

test('only a real item counts as a link doing its work, not the server saying hello', () => {
  const a = connected();
  const offer = { uid: 'SRV-1', type: 't-x-takp-v' }; // the protocol offer every TAK server sends, which we ignore
  for (let i = 1; i <= 3; i++) {
    a.T.connect();
    a.T.linkStatus({ state: 'open' });
    a.feed([offer]);
    assert.equal(a.T.rt.heard, false, 'an ignored event is not work done');
    a.time.set(a.time.get() + 500);
    a.T.closed({ state: 'closed', code: 'CLOSED' });
  }
  assert.equal(a.T.rt.quick, 3);
  assert.equal(a.T.statusText(), 'The server closes the connection right away. It may not accept your certificate.');
  assert.ok(a.T.rt.fails >= 3, 'and it has been backing off all along: ' + a.T.rt.fails);
  // an item really stored is work done
  a.T.connect();
  a.T.linkStatus({ state: 'open' });
  a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]);
  assert.equal(a.T.rt.heard, true);
  a.time.set(a.time.get() + 500);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  assert.equal(a.T.rt.quick, 0);
  // three fast retries in a row do not wipe out what went wrong before: only a link that stood a minute does
  const fails = a.T.rt.fails;
  assert.ok(fails > 0);
  a.T.connect();
  a.T.linkStatus({ state: 'open' });
  a.time.set(a.time.get() + 61000);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  assert.equal(a.T.rt.fails, 0, 'a minute up, and what went wrong before is forgotten');
  assert.equal(a.T.rt.fast, 1, 'this one being the first of the three that may come straight back');
  assert.equal(a.time.pending().filter(x => !x.repeat)[0].at - a.time.get(), 1000);
});

test('a connection the user asked for starts the counts again', async () => {
  const a = connected();
  await flush();
  const spoil = () => { Object.assign(a.T.rt, { fails: 4, quick: 3, fast: 3 }); };
  const counts = () => [a.T.rt.fails, a.T.rt.quick, a.T.rt.fast];
  spoil(); a.T.setHost('10.0.0.9:8089');
  assert.deepEqual(counts(), [0, 0, 0], 'a new address');
  spoil(); a.bridge.pkg = { ok: true, host: '10.0.0.8', port: 8089, state: a.bridge.state_ };
  await a.T.importPackage();
  assert.deepEqual(counts(), [0, 0, 0], 'an imported package');
  spoil(); await a.T.pickCert('ca');
  assert.deepEqual(counts(), [0, 0, 0], 'a certificate chosen');
  spoil(); await a.T.checkCert();
  assert.deepEqual(counts(), [0, 0, 0], 'a fingerprint confirmed');
  spoil(); await a.T.forget();
  await flush();
  assert.deepEqual(counts(), [0, 0, 0], 'and a Forget');
});

test('a press that is ignored while a native call runs changes nothing at all', async () => {
  const a = connected();
  await flush();
  a.T.certDialog();
  const pw = a.T.password('client', true);
  pw.value = 'atakatak';
  a.T.busy = true; // a file dialog is open in front of the app
  await a.T.unlockCert('client');
  assert.deepEqual(a.bridge.passwords, [], 'no password is handed over');
  assert.equal(pw.value, 'atakatak', 'and what was typed is still there to use');
  const was = a.bridge.calls.length;
  await a.T.forget();
  assert.equal(a.bridge.calls.length, was, 'nothing is half-forgotten: no disconnect, no forget');
  assert.equal(a.T.rt.token > 0, true, 'the link is still up');
  await a.T.importPackage();
  await a.T.pickCert('ca');
  await a.T.checkCert();
  assert.equal(a.bridge.calls.length, was);
  a.T.busy = false;
  await a.T.unlockCert('client');
  assert.deepEqual(a.bridge.passwords, ['atakatak'], 'and once it is free, the same press works');
});

test('an object sent under the uid it came with is no longer somebody else\'s live item', async () => {
  const a = connected();
  a.feed([{ uid: 'ATAK-7', type: 'b-m-p-s-m', item: { kind: 'marker', aff: null, lat: 0.1, lon: 0.1 } }]);
  assert.ok(a.T.items.get('ATAK-7').marker, 'drawn while it is the server\'s');
  await a.T.sendFeature({ mb: { id: 'f9', type: 'marker', tak: { uid: 'ATAK-7', type: 'b-m-p-s-m' } } });
  assert.equal(a.bridge.sent[0].wire.uid, 'ATAK-7');
  assert.ok(!a.T.items.has('ATAK-7'), 'and taken off the map at once: the project holds it now');
  assert.equal(a.map.layers.size, 0);
});

test('a server named without a dot is on this network, so it is tried while the device says it is offline', () => {
  const a = load({ online: false, settings: { tak: { host: 'takserver:8089', on: true } } });
  a.T.init();
  assert.equal(a.bridge.calls.filter(c => c[0] === 'connect').length, 1);
  assert.match(a.T.statusText(), /Connecting to takserver:8089/);
  // and one out on the internet is not
  const b = load({ online: false, settings: { tak: { host: 'tak.example.com:8089', on: true } } });
  b.T.init();
  assert.equal(b.bridge.calls.filter(c => c[0] === 'connect').length, 0);
  assert.equal(b.T.statusText(), 'Offline');
});

test('a server that keeps dropping a quiet client says what the keep-alive ping is for', () => {
  const a = connected();
  const drop = () => {
    a.T.connect();
    a.T.linkStatus({ state: 'open' });
    a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]); // it worked: an item was really stored
    a.time.set(a.time.get() + 20000);                // and the server closed it twenty seconds later
    a.T.closed({ state: 'closed', code: 'CLOSED' });
  };
  drop();
  assert.equal(a.T.statusText(), 'Connection closed. Reconnecting.');
  drop(); drop();
  assert.equal(a.T.rt.quiet, 3);
  assert.equal(a.T.statusText(), 'Connection closed. Reconnecting. Try the keep-alive ping.');
  // with the ping on there is nothing left to suggest
  a.T.conf().ping = true;
  assert.equal(a.T.statusText(), 'Connection closed. Reconnecting.');
  a.T.conf().ping = false;
  // a link that stood for minutes is no such server
  a.T.connect();
  a.T.linkStatus({ state: 'open' });
  a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]);
  a.time.set(a.time.get() + 6 * 60000);
  a.T.closed({ state: 'closed', code: 'CLOSED' });
  assert.equal(a.T.rt.quiet, 0);
  assert.equal(a.T.statusText(), 'Connection closed. Reconnecting.');
});

test('a server that hands something over and hangs up at once is no quiet client, and is not asked straight back', () => {
  const a = connected();
  for (let i = 0; i < 4; i++) {
    a.T.connect();
    a.T.linkStatus({ state: 'open' });
    a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]); // it delivered something...
    a.time.set(a.time.get() + 2000);                 // ...and was gone two seconds later
    a.T.closed({ state: 'closed', code: 'CLOSED' });
  }
  assert.equal(a.T.rt.quiet, 0, 'a link that never stood is no client the server dropped for being quiet');
  assert.ok(!a.T.statusText().includes('keep-alive'), 'so the ping is not suggested: ' + a.T.statusText());
  assert.equal(a.T.rt.fast, 0, 'and it is none of the three that may come straight back');
  const wait = a.time.pending().filter(x => !x.repeat)[0];
  assert.ok(wait && wait.at - a.time.get() > 1000, 'the waiting backs off instead: ' + (wait ? wait.at - a.time.get() : 'nothing waiting'));
});

test('a link that stood ten seconds and delivered something starts the waiting afresh, and still backs off', () => {
  const a = connected();
  const at = [];
  a.bridge.connect = () => { at.push(a.time.get()); return Promise.resolve({ ok: true }); };
  // a server that hands over an item, stands ten seconds and drops the link, for five minutes
  const end = a.time.get() + 300000;
  while (a.time.get() < end) {
    a.T.linkStatus({ state: 'open' });
    a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]);
    a.time.advance(10500);
    a.T.closed({ state: 'closed', code: 'CLOSED' });
    assert.ok(a.T.rt.fails <= 1, 'the work it did is not held against it: the waiting never climbs (' + a.T.rt.fails + ')');
    const wait = a.time.pending().filter(x => !x.repeat)[0];
    assert.ok(wait, 'and it is asked again');
    assert.ok(wait.at - a.time.get() >= 1000, 'after a wait, never at once');
    a.time.advance(wait.at - a.time.get() + 10);
  }
  const most = at.reduce((n, t) => Math.max(n, at.filter(x => x >= t && x < t + 10000).length), 0);
  assert.ok(most <= 2, 'so native\'s limit of about ten connections in ten seconds is nowhere near: ' + most);
  assert.ok(at.length > 10, 'and the picture keeps coming back: ' + at.length);
});

test('a refusal nobody will retry does not leave a connected-looking dot', () => {
  const a = connected();
  a.feed([contact('c1', { lat: 0.1, lon: 0.1 })]);
  assert.deepEqual(a.T.dot()[0], 'on');
  for (const code of ['NO_CERT', 'CLIENT_CERT_EXPIRED', 'UNTRUSTED', 'SERVER_CERT_EXPIRED', 'NAME_MISMATCH', 'PIN_CHANGED', 'CLIENT_REJECTED', 'NOT_TLS']) {
    a.T.rt.link = 'closed'; a.T.rt.code = code;
    assert.equal(a.T.dot()[0], 'off', code + ': the dot is not green');
    assert.equal(a.T.dot()[1], a.T.statusText(), code + ': and says why, in the status line\'s own words');
  }
  // one that is retried is still a link on its way back
  a.T.rt.code = 'REFUSED';
  assert.equal(a.T.dot()[0], 'on');
});

test('a refusal says only what it is: no note about sending or about the certificate\'s storage', () => {
  const a = connected({ conf: { self: true } });
  a.T.cert = { client: { subject: 'user1', validTo: 0 }, ca: [], kept: false };
  assert.match(a.T.statusText(), /cannot encrypt the certificate/, 'while the link is up it says so');
  a.T.closed({ state: 'closed', code: 'UNTRUSTED' });
  assert.equal(a.T.statusText(), 'The server\'s certificate is not from your CA. Not connected.');
});

/* ================================================================ the certificate work */

test('one native call at a time, with the buttons that start it disabled while it runs', async () => {
  const a = connected();
  await flush();
  const btn = el('button'), x = el('button');
  a.doc.qsa['#takItem .btn-row button, #takCertDialog [data-pick], #takCertDialog [data-unlock]'] = [btn, x];
  let open = 0;
  a.bridge.importPackage = () => new Promise(r => { open++; a.resolve = () => r({ canceled: true }); });
  const first = a.T.importPackage();
  assert.equal(btn.disabled, true, 'the buttons are not pressed again while a file dialog is open');
  assert.match(a.T.panelHtml('', 'all'), /data-act="tak-import" disabled/, 'and a panel drawn meanwhile says so');
  await a.T.importPackage(); // a second press does nothing at all
  assert.equal(open, 1);
  a.resolve();
  await first;
  assert.equal(btn.disabled, false);
  assert.equal(a.T.busy, false);
});

test('the certificate dialog never opens with a password box, or a password, left from the last time', async () => {
  const a = connected();
  await flush();
  a.T.certDialog();
  a.bridge.pick = { needPassword: true };
  await a.T.pickCert('client');
  const pw = a.T._dlg.querySelector('.tak-cert-row[data-kind="client"]').querySelector('[data-pw]');
  pw.querySelector('input').value = 'atakatak';
  assert.equal(pw.hidden, false);
  // closed by its ✕, by Done, by the backdrop or by Escape: the box goes and the password with it
  a.T._dlg.dispatch('keydown', { key: 'Escape', target: { closest: () => null, matches: () => false } });
  assert.equal(pw.hidden, true);
  assert.equal(pw.querySelector('input').value, '');
  pw.hidden = false; pw.querySelector('input').value = 'again';
  a.T.certDialog();
  assert.equal(pw.hidden, true, 'and it is opened clean the next time');
  assert.equal(pw.querySelector('input').value, '');
  // each file button says which file it is for
  assert.match(a.T._dlg.innerHTML, /aria-label="Choose your certificate file"/);
  assert.match(a.T._dlg.innerHTML, /aria-label="Choose the server CA file"/);
  assert.match(a.T._dlg.innerHTML, /aria-label="Password of your certificate file"/);
});

test('an imported package fills the address box that is on screen, not only the setting', async () => {
  const a = connected();
  const box = el('input');
  box.value = '10.0.0.5:8089';
  a.doc.qsa['#takItem .tak-host'] = [box];
  a.doc.querySelector = sel => (sel === '#takItem .tak-host' ? box : null);
  a.bridge.pkg = { ok: true, host: '192.168.9.9', port: 8090, name: 'Trial', state: { client: { subject: 'u', validTo: 0 }, ca: [], kept: true } };
  await a.T.importPackage();
  assert.equal(box.value, '192.168.9.9:8090', 'a box that was typed in no longer follows its value attribute');
});

/* ================================================================ copying into the project */

test('a second copy of the same item is an object of its own, with no TAK event behind it', () => {
  const a = connected();
  a.feed([contact('ATAK-3', { name: 'Bravo' })]);
  a.T.copyToProject('ATAK-3');
  same(a.MB.restored[0].tak, { uid: 'ATAK-3', type: 'a-f-G-U-C' });
  // the project now holds that object: a second copy must not be a second object under the same uid
  a.MB.featureLayers.x1 = { mb: { id: 'x1', type: 'marker', tak: { uid: 'ATAK-3', type: 'a-f-G-U-C' } } };
  a.T.copyToProject('ATAK-3');
  assert.equal(a.MB.restored[1].tak, undefined);
  assert.equal(a.MB.commits.length, 2);
});

test('nothing is copied into the project while it is being presented, and a hidden layer says so', () => {
  const a = connected();
  a.feed([contact('ATAK-4', { name: 'Charlie' })]);
  a.MB.presenter = { active: true };
  a.T.select('ATAK-4');
  assert.ok(!a.T.popup.getContent().innerHTML.includes('data-tak-copy'), 'no button to press');
  a.T.copyToProject('ATAK-4');
  assert.deepEqual(a.MB.restored, []);
  // and in an ordinary session, a hidden active layer is said once, the way every other add says it
  a.MB.presenter = { active: false };
  let noted = null;
  a.MB.noteAdded = f => { noted = f; return true; };
  a.T.copyToProject('ATAK-4');
  assert.equal(a.MB.restored.length, 1);
  assert.ok(noted, 'MB.noteAdded was asked');
  assert.deepEqual(a.said, [], 'so no second toast of our own');
});

/* ================================================================ the file and its place in the app */

test('js/tak.js is loaded by the page and kept by the service worker', () => {
  assert.ok(read('index.html').includes('<script src="js/tak.js"></script>'));
  assert.ok(read('sw.js').includes("'./js/tak.js'"));
});

test('the TAK block looks like the other live sources, and the stylesheet knows its pane', () => {
  const src = read('js/tak.js'), css = read('css/app.css');
  assert.match(src, /<summary class="ds-source-head">[^\n]*dotHtml\(/, 'its own on/off dot');
  assert.match(src, /popup\.openOn\(MB\.map\);\r?\n\s*popup\.options\.autoPan = false;/, 'its popup pans only as it opens');
  assert.match(css, /#map\.mb-crosshair \.mb-tak-pane \.mb-marker-icon,\r?\n#map\.mb-scale-tool \.mb-tak-pane \.mb-marker-icon \{ pointer-events: none; \}/,
    'the drawing tools click through the symbols');
  assert.match(css, /\.mb-tak-pane\.labels \.mb-tak-label, \.mb-tak\.sel \.mb-tak-label \{ display: block; \}/, 'the pane\'s labels');
  // the two boxes that open with their buttons or their switches: every other box in the panel opens with a head,
  // and the space meant to hold them apart from it would be an empty strip at the top
  assert.match(css, /#takSource \.data-item > :is\(\.btn-row, \.subsets\):first-child \{ margin-top: 0; \}/, 'no empty strip above the first row of a box');
  assert.match(src, /class="mb-tak-dir mb-ground-angle"/, 'the course arrow lies on the ground');
});

test('the privacy policy and the README say what live TAK sends, and what it is sent under', () => {
  const p = read('privacy.html'), r = read('README.md');
  assert.match(p, /<b>Your TAK server<\/b>, only when you connect to one \(desktop and Android apps\)\./);
  assert.match(p, /<h2>TAK \(optional\)<\/h2>/);
  assert.match(p, /never saved in a project, never sent to cloud sync/);
  // the ping is the exception to "nothing is sent until you send it", in both texts
  assert.match(p, /apart from the <b>Keep-alive ping<\/b>/);
  assert.match(r, /apart from the \*Keep-alive ping\*/);
  // every message's contents, and the device id behind the ones that are sent by themselves
  assert.match(p, /That id is made of the project's id and the object's id/, 'what an object is sent as');
  assert.match(p, /your callsign, your team and role, your position and its accuracy, your course[^<]*this app's name and version, and this device's id/, 'what a position holds');
  assert.match(p, /the last one is sent on, with its age in the message, and after a quarter of an hour nothing is sent at all/, 'how old a position may be');
  assert.match(p, /goes out under the id it came with/, 'an object that came from TAK keeps its id');
  assert.match(p, /the desktop app keeps the certificate and its private key[^<]*and not the password; the Android app keeps the file itself and its password/, 'what each app keeps');
  assert.match(p, /the vehicle's name, its position, course, speed and altitude, the team and role you set above, this app's version, and an id made of this device's id and the vehicle's MAVLink system number/, 'what a drone holds');
  assert.match(p, /<h3>This device's id<\/h3>/);
  assert.match(p, /16 random characters/);
  assert.match(p, /made the first time this device sends something/);
  assert.match(p, /<b>Forget<\/b> \(Data → TAK\) deletes it, and a new one is made the next time you send something\./);
  assert.match(r, /## TAK/);
  assert.match(r, /npm run tak:fake/);
  assert.match(r, /16 random characters made at the first send/);
  assert.match(r, /While \*Send my position\* or \*Publish drones\* is on, the block and its status line say so/, 'the README claims only what the panel does');
});
