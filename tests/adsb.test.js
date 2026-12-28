'use strict';
// Live air traffic (js/adsb.js) with several sources on: one marker per aircraft, and what it shows is the freshest data
// any source has. The real module runs in a sandbox with a stub map, fake feeds (a receiver, adsb.fi, adsb.lol) and a
// clock the tests move.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { counting } = require('./counting');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..'); // (GENGIS_ROOT: run the tests against another copy of the code)
const T0 = Date.UTC(2026, 9, 28, 12, 0, 0);

// (count: the page keeps count of the steps its code takes, tests/counting.js)
function makeAdsb(count) {
  const clock = { t: T0 };
  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [clock.t])); }
    static now() { return clock.t; }
  }
  const classes = () => {
    const s = new Set();
    return { toggle: (c, on) => { if (on === undefined ? !s.has(c) : on) s.add(c); else s.delete(c); }, add: c => s.add(c), remove: c => s.delete(c), contains: c => s.has(c) };
  };
  const node = () => ({ style: { setProperty() {} }, classList: classes(), setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, innerHTML: '', textContent: '' });
  const layers = new Set();
  const wrap = { classList: classes() }; // the map's wrapper: "narrow" says which corner the overlays dock in (ui.js fitDock)
  const map = {
    createPane: () => node(), getPane: () => node(), on() {}, getZoom: () => 9, getBearing: () => 0, getPitch: () => 0,
    getCenter: () => ({ wrap: () => ({ lat: 40.64, lng: -73.78, distanceTo: () => 30000 }) }),
    getBounds: () => ({ pad: () => ({ contains: () => true }), getNorthEast: () => ({}) }),
    viewBounds: () => ({ pad: () => ({ contains: () => true }), getNorthEast: () => ({}) }), // flat, the view itself
    removeLayer: m => { layers.delete(m); }, closePopup() {}, setView(ll, zoom) { map.view = [ll[0], ll[1], zoom]; },
    attributionControl: { addAttribution() {}, removeAttribution() {} }
  };
  const kit = {
    marker(ll, opts) {
      const el = node();
      el.firstChild = node(); el.lastChild = node();
      const m = { ll, options: Object.assign({}, opts), setLatLng(x) { m.ll = x; return m; }, getElement: () => el, on() { return m; }, addTo() { layers.add(m); return m; } };
      return m;
    },
    divIcon: o => o,
    popup() {
      const p = { options: {}, setLatLng(x) { p.ll = x; return p; }, setContent(n) { p.node = n; return p; }, getContent: () => p.node, on() { return p; }, openOn() { return p; } };
      return p;
    },
    // a map control: it keeps the element its onAdd returns, and setPosition re-adds that same element in the other
    // corner, as the kit's does (`adds`: how many times it was added, so a needless move shows)
    Control: {
      extend: proto => function (options) {
        this.options = Object.assign({}, options);
        this.adds = 0;
        this.addTo = () => { this.el = proto && proto.onAdd ? proto.onAdd() : null; this.adds++; return this; };
        this.getPosition = () => this.options.position;
        this.setPosition = pos => { this.options.position = pos; if (this.adds) this.addTo(); return this; };
      }
    },
    DomEvent: { stopPropagation() {}, stop() {} }
  };
  // feeds: source id -> the JSON it answers with (a value, or a function returning one or a promise of one)
  const feeds = {};
  const fetch = async url => {
    const id = /rx\.test/.test(url) ? 'dump1090' : (/adsb\.fi/.test(url) ? 'adsbfi' : (/adsb\.lol/.test(url) ? 'adsblol' : ''));
    let body = feeds[id];
    if (typeof body === 'function') body = await body(url);
    if (body == null) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const MB = {
    native: { app: false, platform: 'web' }, // (js/native.js, outside the Android app: MB.getText is fetch)
    getText: async (url, timeout) => { const r = await fetch(url, { cache: 'no-store' }); return { ok: r.ok, status: r.status, text: await r.text() }; },
    escapeHtml: s => String(s), zoomText: t => String(t), setZoomText() {}, settings: {}, saveSettings() {}, autosave: null, toast() {}, on() {}, emit() {},
    map, kit, chosenZoom: () => map.getZoom(), tools: { current: 'select' }, state: { units: 'nautical' }, formatLatLng: p => p.lat + ', ' + p.lng,
    ICON: { search: '' }, data: { sourceOpen: () => false, infoIcon: () => '', dotHtml: id => '<span id="' + id + '"></span>', setDot: () => {} }
  };
  const ctx = {
    window: { MB, gengisDesktop: {} }, MB, // (the desktop app: the community networks are offered there only)
    Date: FakeDate, fetch, AbortController, URL, console,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0,
    document: { hidden: false, addEventListener() {}, createElement: node, getElementById: id => (id === 'mapwrap' ? wrap : null), querySelector: () => null },
    navigator: { onLine: true }, location: { protocol: 'http:' }
  };
  vm.createContext(ctx);
  const steps = count ? counting(ctx) : null;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/adsb.js'), 'utf8'), ctx, { filename: 'js/adsb.js' });
  const A = MB.adsb;
  A.srcConf('dump1090').url = 'http://rx.test:8080';
  A.init();

  const app = {
    A, MB, feeds, layers, clock, wrap, steps,
    advance: ms => { clock.t += ms; },
    on: (...ids) => ids.forEach(id => { A.enable(id, true); assert.ok(A.rt[id].on, id + ' is on'); }),
    poll: async id => { await A.poll(A.sources.find(s => s.id === id)); },
    // what each source answers: its own JSON shape, its snapshot made `lag` ms before the request
    rx: (list, lag) => { feeds.dump1090 = { now: (clock.t - (lag || 0)) / 1000, messages: 1, aircraft: list }; },
    fi: (list, lag) => { feeds.adsbfi = { now: (clock.t - (lag || 0)) / 1000, aircraft: list, resultCount: list.length, ptime: 1 }; },
    lol: (list, lag) => { feeds.adsblol = { ac: list, msg: 'No error', now: clock.t - (lag || 0), total: list.length, ctime: clock.t, ptime: 0 }; },
    // the aircraft entries with this address (as shown: upper case, without a "~")
    entries: hex => [...A.aircraft.values()].filter(e => e.info && e.info.hex.toUpperCase() === hex.toUpperCase()),
    one(hex) { const l = app.entries(hex); assert.equal(l.length, 1, 'one entry for ' + hex); return l[0]; },
    markersAt: () => [...layers].map(m => [m.ll[0], m.ll[1]]),
    // every marker on the map belongs to an aircraft entry, and no entry has two
    checkMarkers() {
      const owned = [...A.aircraft.values()].map(e => e.marker).filter(Boolean);
      assert.equal(new Set(owned).size, owned.length, 'no marker shared');
      assert.equal(layers.size, owned.length, 'no orphan markers on the map');
      owned.forEach(m => assert.ok(layers.has(m), 'every entry marker is on the map'));
    }
  };
  return app;
}

const ac = (hex, lat, lon, extra) => Object.assign({ hex, type: 'adsb_icao', lat, lon, seen_pos: 0.1, seen: 0.1, alt_baro: 10000, gs: 300, track: 90 }, extra || {});

/* ---------------------------------------------------------------- one marker per aircraft */

test('ADS-B: the same aircraft from three sources is one marker, whatever case or padding its address comes in', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi', 'adsblol');
  app.rx([ac('A1B2C3', 40.1, -73.1)]);
  app.fi([ac(' a1b2c3 ', 40.1001, -73.1)]);
  app.lol([ac('a1b2c3', 40.1002, -73.1)]);
  await app.poll('dump1090'); await app.poll('adsbfi'); await app.poll('adsblol');
  const e = app.one('a1b2c3');
  assert.deepEqual([...e.srcs].sort(), ['adsbfi', 'adsblol', 'dump1090'], 'every source counted for the one aircraft');
  assert.equal(app.layers.size, 1);
  app.checkMarkers();
});

test('ADS-B: a non-ICAO address (~) merges with itself across sources, never with the ICAO address of the same digits', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi', 'adsblol');
  app.rx([ac('~c0ffee', 41, -74, { type: 'tisb_other' })]);
  app.fi([ac('~C0FFEE', 41.001, -74, { type: 'tisb_other' })]);
  app.lol([ac('c0ffee', 35, -80)]); // a different aircraft, far away
  await app.poll('dump1090'); await app.poll('adsbfi'); await app.poll('adsblol');
  const l = app.entries('c0ffee');
  assert.equal(l.length, 2, 'two aircraft');
  const tisb = l.find(e => e.info.nonIcao), icao = l.find(e => !e.info.nonIcao);
  assert.ok(tisb && icao);
  assert.deepEqual([...tisb.srcs].sort(), ['adsbfi', 'dump1090']);
  assert.equal(icao.info.lat, 35, 'the ICAO aircraft stays where it is');
  assert.ok(Math.abs(tisb.info.lat - 41) < 0.01, 'the TIS-B target stays where it is');
  assert.equal(app.layers.size, 2);
  app.checkMarkers();
});

test('ADS-B: one source listing an aircraft twice still makes one marker, at its fresher position', async () => {
  const app = makeAdsb();
  app.on('adsbfi');
  app.fi([ac('abcdef', 40.2, -73, { seen_pos: 0.2 }), ac('ABCDEF', 40.1, -73, { seen_pos: 9 })]);
  await app.poll('adsbfi');
  assert.equal(app.one('abcdef').info.lat, 40.2);
  assert.equal(app.layers.size, 1);
});

/* ---------------------------------------------------------------- the freshest data wins */

test('ADS-B: the position shown is the freshest by the data\'s own age, not the source that answered last', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi', 'adsblol');
  app.fi([ac('a00001', 40.3, -73, { seen_pos: 0.3 })]);
  app.lol([ac('a00001', 40.25, -73, { seen_pos: 2 })]);
  app.rx([ac('a00001', 40.2, -73, { seen_pos: 6, seen: 0.2 })]); // the receiver last heard a position 6 s ago
  await app.poll('adsbfi'); await app.poll('adsblol'); await app.poll('dump1090');
  assert.equal(app.one('a00001').info.lat, 40.3);
  assert.deepEqual(app.markersAt(), [[40.3, -73]], 'one icon, at the freshest report exactly');
});

test('ADS-B: a fast aircraft stands where it was reported until a newer report, then is there at once, its details too', async () => {
  const app = makeAdsb();
  app.on('dump1090');
  const report = lon => app.rx([ac('a00009', 40.3, lon, { gs: 450, flight: 'FAST1   ' })]);
  report(-73);
  await app.poll('dump1090');
  const e = app.one('a00009');
  app.A.renderLookup = () => {}; // (the look-up box is filled in the page only)
  app.A.select(e.id);
  const at = (lon, when) => {
    assert.deepEqual(app.markersAt(), [[40.3, lon]], 'the icon ' + when);
    assert.deepEqual([...app.A.popup.ll], [40.3, lon], 'the details ' + when);
  };
  at(-73, 'as first reported');
  // the same position again and again, and the map drawn in between (a pan does that)
  for (let ms = 250; ms <= 2500; ms += 250) {
    app.advance(250);
    if (ms % 1000 === 0) { report(-73); await app.poll('dump1090'); } else app.A.render();
    at(-73, ms + ' ms on');
  }
  const icon = e.marker, put = [];
  const setLatLng = icon.setLatLng;
  icon.setLatLng = ll => { put.push([ll[0], ll[1]]); return setLatLng(ll); };
  report(-72.99);
  await app.poll('dump1090');
  at(-72.99, 'on the new report');
  assert.equal(e.marker, icon, 'the same icon');
  assert.deepEqual(put, [[40.3, -72.99]], 'put there in one step');
  app.advance(700);
  await app.A.find('FAST1');
  assert.deepEqual(app.MB.map.view, [40.3, -72.99, 9], '"Find aircraft" goes to the reported position');
  at(-72.99, 'once found');
});

test('ADS-B: a receiver that gives no position age (the original dump1090) does not pass an old position off as new', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi');
  app.fi([ac('a00002', 40.3, -73, { seen_pos: 1, seen: 1 })]);
  // data.json: a bare list, "seen" only
  app.feeds.dump1090 = [{ hex: 'a00002', lat: 40.1, lon: -73, validposition: 1, altitude: 9000, speed: 280, track: 90, validtrack: 1, seen: 25 }];
  await app.poll('adsbfi'); await app.poll('dump1090');
  assert.equal(app.one('a00002').info.lat, 40.3);
});

test('ADS-B: a snapshot served late (older than the last one from the same source) does not move the aircraft back', async () => {
  const app = makeAdsb();
  app.on('adsblol', 'adsbfi');
  app.lol([ac('a00003', 40.2, -73)]);
  await app.poll('adsblol');
  app.advance(5000);
  app.lol([ac('a00003', 40.1, -73)], 8000); // a lagging server: its snapshot is from before the one already shown
  await app.poll('adsblol');
  assert.equal(app.one('a00003').info.lat, 40.2, 'same source');
  // across sources: adsb.fi has a fresh position; adsb.lol answers after it, with a snapshot made 5 s before
  app.fi([ac('a00003', 40.3, -73)]);
  await app.poll('adsbfi');
  app.advance(1000);
  app.lol([ac('a00003', 40.25, -73)], 5000);
  await app.poll('adsblol');
  assert.equal(app.one('a00003').info.lat, 40.3, 'across sources');
  assert.equal(app.layers.size, 1);
});

test('ADS-B: a newer report with an older position keeps the position but updates the rest', async () => {
  const app = makeAdsb();
  app.on('adsbfi');
  app.fi([ac('a00008', 40.2, -73, { seen_pos: 0.1, alt_baro: 10000 })]);
  await app.poll('adsbfi');
  app.advance(1000);
  app.fi([ac('a00008', 40.1, -73, { seen_pos: 3, seen: 0.1, alt_baro: 11000 })]);
  await app.poll('adsbfi');
  const a = app.one('a00008').info;
  assert.equal(a.lat, 40.2);
  assert.equal(a.alt, 11000);
});

test('ADS-B: altitude, speed and callsign come from the freshest report that carries them', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi', 'adsblol');
  app.fi([ac('a00004', 40.1, -73, { seen_pos: 3, seen: 3, alt_baro: 12000, gs: 280, flight: 'AAA1    ', squawk: '1200', emergency: 'general' })]);
  app.lol([ac('a00004', 40.15, -73, { seen_pos: 5, seen: 1, alt_baro: 12100, flight: 'BBB2    ', squawk: '1201', emergency: 'none', gs: undefined })]);
  app.rx([{ hex: 'a00004', lat: 40.2, lon: -73, seen_pos: 0.2, seen: 0.2, gs: 310 }]); // freshest position, no altitude or callsign
  await app.poll('adsbfi'); await app.poll('adsblol'); await app.poll('dump1090');
  const a = app.one('a00004').info;
  assert.equal(a.lat, 40.2, 'position from the receiver');
  assert.equal(a.gs, 310, 'speed from the receiver');
  assert.equal(a.alt, 12100, 'altitude from adsb.lol (heard 1 s ago, adsb.fi 3 s ago)');
  assert.equal(a.flight, 'BBB2', 'callsign from adsb.lol');
  assert.equal(a.squawk, '1201');
  assert.equal(a.emergency, '', 'the newer "no emergency" stands');
});

/* ---------------------------------------------------------------- staleness */

test('ADS-B: one source dropping an aircraft another still reports: no jump back, then the other takes over', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi');
  app.rx([ac('a00005', 40.5, -73, { seen_pos: 0.1 }), ac('a00006', 41, -73)]);
  app.fi([ac('a00005', 40.4, -73, { seen_pos: 4 })]);
  await app.poll('adsbfi'); await app.poll('dump1090');
  assert.equal(app.one('a00005').info.lat, 40.5);
  assert.equal(app.layers.size, 2);
  // the receiver loses both: a00006 had no other source and goes; a00005 stays at its last (and freshest) position
  app.advance(1000);
  app.rx([]);
  await app.poll('dump1090');
  assert.equal(app.entries('a00006').length, 0);
  assert.equal(app.one('a00005').info.lat, 40.5, 'not moved back to adsb.fi\'s older position');
  assert.equal(app.layers.size, 1);
  // adsb.fi still has the older position: nothing changes
  app.fi([ac('a00005', 40.4, -73, { seen_pos: 5 })]);
  await app.poll('adsbfi');
  assert.equal(app.one('a00005').info.lat, 40.5);
  // then a fresher one from adsb.fi
  app.advance(1000);
  app.fi([ac('a00005', 40.6, -73, { seen_pos: 0.2 })]);
  await app.poll('adsbfi');
  const e = app.one('a00005');
  assert.equal(e.info.lat, 40.6);
  assert.deepEqual([...e.srcs], ['adsbfi'], 'only the source still reporting it');
  // adsb.fi drops it too: gone
  app.fi([]);
  await app.poll('adsbfi');
  assert.equal(app.entries('a00005').length, 0);
  assert.equal(app.layers.size, 0);
  app.checkMarkers();
});

test('ADS-B: an aircraft goes once every source\'s position for it is too old, a feed stuck on one snapshot included', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi');
  app.rx([ac('a00007', 40, -73)]);
  app.fi([ac('a00007', 40, -73.01, { seen_pos: 2 })]);
  await app.poll('dump1090'); await app.poll('adsbfi');
  assert.equal(app.layers.size, 1);
  // the receiver keeps serving the same snapshot (same "now"); adsb.fi stops answering with this aircraft's updates
  const stuck = app.feeds.dump1090;
  app.advance(30000);
  await app.poll('dump1090');
  assert.equal(app.layers.size, 1, 'still shown at 30 s');
  assert.ok(app.one('a00007').marker.getElement().classList.contains('stale'), 'faded');
  app.advance(31000);
  app.feeds.dump1090 = stuck;
  await app.poll('dump1090');
  assert.equal(app.entries('a00007').length, 0, 'removed after a minute');
  assert.equal(app.layers.size, 0);
});

/* ---------------------------------------------------------------- turning a source off */

test('ADS-B: turning a source off mid-flight leaves one marker per aircraft still reported, none for the rest', async () => {
  const app = makeAdsb();
  app.on('dump1090', 'adsbfi');
  app.rx([ac('b00001', 40.5, -73, { seen_pos: 0.1 }), ac('b00002', 41, -73)]);
  app.fi([ac('b00001', 40.4, -73, { seen_pos: 3 }), ac('b00003', 42, -73)]);
  await app.poll('dump1090'); await app.poll('adsbfi');
  assert.equal(app.layers.size, 3);
  // a receiver request still in flight when it is turned off
  let release;
  app.feeds.dump1090 = () => new Promise(r => { release = () => r({ now: app.clock.t / 1000, aircraft: [ac('b00001', 40.7, -73), ac('b00002', 41, -73)] }); });
  const inflight = app.poll('dump1090');
  app.A.disable('dump1090');
  release();
  await inflight;
  assert.equal(app.entries('b00002').length, 0, 'the receiver-only aircraft is gone');
  assert.equal(app.one('b00001').info.lat, 40.4, 'the shared one is now where adsb.fi has it');
  assert.deepEqual([...app.one('b00001').srcs], ['adsbfi']);
  assert.equal(app.layers.size, 2);
  app.checkMarkers();
  // and back on
  app.advance(1000);
  app.rx([ac('b00001', 40.8, -73), ac('b00002', 41, -73)]);
  app.on('dump1090');
  await app.poll('dump1090');
  assert.equal(app.one('b00001').info.lat, 40.8);
  assert.equal(app.layers.size, 3);
  app.checkMarkers();
  // the other off: only the receiver's
  app.A.disable('adsbfi');
  assert.equal(app.entries('b00003').length, 0);
  assert.equal(app.layers.size, 2);
  app.checkMarkers();
});

/* ---------------------------------------------------------------- the map's overlays */

test('ADS-B: a narrow map docks the altitude legend and the zoom hint in the bottom left column, each keeping its element', () => {
  const app = makeAdsb();
  app.MB.liveZoomHint('aircraft', true);
  const hint = app.MB.liveZoomHintCtl, legend = app.A.legendCtl;
  assert.ok(hint && legend, 'both controls are kept, not only their elements');
  assert.deepEqual([hint.getPosition(), legend.getPosition()], ['bottomright', 'bottomright'], 'a wide map: beside the scale bar');
  const els = [hint.el, legend.el];
  app.A.dock(true);
  assert.deepEqual([hint.getPosition(), legend.getPosition()], ['bottomleft', 'bottomleft']);
  assert.deepEqual([hint.el, legend.el], els, 'the same elements re-added: what each shows (and whether it is hidden) comes along');
  const adds = [hint.adds, legend.adds];
  app.A.dock(true);
  assert.deepEqual([hint.adds, legend.adds], adds, 'already in that corner: nothing moved');
  app.A.dock(false);
  assert.deepEqual([hint.getPosition(), legend.getPosition()], ['bottomright', 'bottomright'], 'wide again: back beside the scale bar');
  // a hint first needed while the map is narrow is made in the corner the map is using
  const narrow = makeAdsb();
  narrow.wrap.classList.add('narrow');
  narrow.MB.liveZoomHint('vessels', true);
  assert.equal(narrow.MB.liveZoomHintCtl.getPosition(), 'bottomleft');
  assert.equal(narrow.A.legendCtl.getPosition(), 'bottomright', 'the legend was built before the map was measured: dock() moves it');
  narrow.A.dock(true);
  assert.equal(narrow.A.legendCtl.getPosition(), 'bottomleft');
});

/* ---------------------------------------------------------------- cost */

test('ADS-B: merging hundreds of aircraft from three sources each second stays cheap', async () => {
  const list = (from, n, salt) => Array.from({ length: n }, (_, i) => ac((from + i).toString(16).padStart(6, '0'), 40 + i / 1000, -73 + salt / 1000, { seen_pos: (i % 7) / 2, seen: (i % 5) / 2, flight: 'F' + i }));
  // n aircraft from each source, part of them the others' as well; what a second's three polls cost once all are known
  const traffic = async (n, shift) => {
    const app = makeAdsb(true);
    app.on('dump1090', 'adsbfi', 'adsblol');
    let cost = 0;
    for (let k = 0; k < 3; k++) {
      app.rx(list(0xa00000, n, k)); app.fi(list(0xa00000 + shift, n, k)); app.lol(list(0xa00000 + 2 * shift, n, k));
      cost = await app.steps(async () => { await app.poll('dump1090'); await app.poll('adsbfi'); await app.poll('adsblol'); });
      app.advance(1000);
    }
    return { app, cost };
  };
  const { app, cost } = await traffic(600, 256), few = await traffic(75, 32);
  assert.equal(app.A.aircraft.size, 1112, 'one entry per address');
  assert.equal(app.layers.size, 1112);
  app.checkMarkers();
  assert.ok(cost < few.cost * 10, `eight times the aircraft, eight times the work: ${cost} steps, and ${few.cost}`);
});

test('a receiver address with a long run of ? in it is read through once, for air traffic and for vessels', () => {
  // `/[?#].*$/` is retried from every one of them when the address has a line break after one - a project file can
  // carry such an address, and it reaches this on every connection attempt - and each try reads to the end before
  // it fails: 60,000 of them took two seconds of the page's time, 320,000 held it for two.
  const air = makeAdsb().A;
  // js/ais.js needs nothing of the page to be read, so it is run here beside it rather than in a harness of its own
  const sea = (() => {
    const ctx = { window: { MB: { kit: {} } }, console: { warn() {}, log() {}, error() {} }, Math, Date, JSON, URL, setTimeout, clearTimeout,
      setInterval: () => 0, clearInterval: () => {}, document: { createElement: () => ({ style: {}, appendChild() {} }), getElementById: () => null },
      fetch: async () => ({}), navigator: {}, performance: { now: () => 0 } };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ais.js'), 'utf8'), ctx, { filename: 'js/ais.js' });
    return ctx.window.MB.ais;
  })();

  for (const [what, mod] of [['air traffic', air], ['vessels', sea]]) {
    const nasty = 'rx.test:8080/' + '?'.repeat(60000) + '\nx';
    const t0 = Date.now();
    const urls = mod.receiverUrls(nasty);
    const took = Date.now() - t0;
    assert.ok(took < 500, what + ': the address is read without the page being held up (' + took + ' ms)');
    assert.ok(urls.length > 0 && urls.every(u => !u.includes('?')), what + ': and the query is cut off it: ' + urls[0]);

    // and the addresses a receiver is really tried at are unchanged
    // (the modules run in sandboxes of their own, so what they answer is compared as plain text)
    const list = u => Array.from(mod.receiverUrls(u));
    assert.deepEqual(list('rx.test:8080/?a=1#b'), list('rx.test:8080'), what + ': the query and the fragment are cut, as they always were');
    assert.deepEqual(list('http://rx.test:8080/data/aircraft.json?x=1'), ['http://rx.test:8080/data/aircraft.json'], what + ': a file is asked for as it is');
    assert.deepEqual(list(''), [], what + ': and nothing at all is no address');
  }
});

/* ---------------------------------------------------------------- what a community network is asked for */

// The ground in NM east and north of the map center, on a screen of 1000 x 800: tilted, its edge at the top is `far`
// NM away and as much wider, the one at the bottom `near` NM; flat it is a rectangle of 100 x 80.
function ground(app, { bearing = 0, pitch = 0, near = 40, far = 40 }) {
  const at = (x, y) => ({ x, y, lat: 40 + y / 60, lng: -100 + x / 60, wrap() { return this; }, distanceTo: o => Math.hypot(o.x - x, o.y - y) * 1852 });
  const r = bearing * Math.PI / 180, turn = (x, y) => at(x * Math.cos(r) + y * Math.sin(r), y * Math.cos(r) - x * Math.sin(r));
  Object.assign(app.MB.map, {
    getBearing: () => bearing, getPitch: () => pitch, getSize: () => ({ x: 1000, y: 800 }), getCenter: () => at(0, 0),
    containerPointToLatLng: ([x, y]) => { // seen in perspective: `far` at the top, `near` at the bottom, 0 in the middle
      const v = 1 - y / 400, k = (far - near) / (far + near), d = v * far * (1 - k) / (1 - v * k);
      return turn((x / 500 - 1) * 50 * (1 + d / 80), d);
    }
  });
  app.MB.map.viewBounds = () => ({ pad: () => ({ contains: () => true }), getNorthEast: () => at(50, 40) });
  const corners = [[0, 0], [1000, 0], [0, 800], [1000, 800]].map(p => app.MB.map.containerPointToLatLng(p));
  return { corners, at: q => at((q.lng + 100) * 60, (q.lat - 40) * 60) };
}
async function asks(app) {
  let url = '';
  app.feeds.adsbfi = u => { url = u; return { now: app.clock.t / 1000, aircraft: [] }; };
  if (!app.A.rt.adsbfi.on) app.on('adsbfi');
  await app.poll('adsbfi');
  const m = /\/lat\/([-\d.]+)\/lon\/([-\d.]+)\/dist\/(\d+)$/.exec(url);
  return { url, lat: +m[1], lng: +m[2], nm: +m[3], note: app.A.rt.adsbfi.note };
}

test('ADS-B: flat and north-up, a network is asked around the map center out to the corner of the view', async () => {
  const app = makeAdsb();
  ground(app, {});
  const q = await asks(app);
  assert.equal(q.url, 'https://opendata.adsb.fi/api/v2/lat/40.0000/lon/-100.0000/dist/65');
  assert.equal(q.note, '');
});

test('ADS-B: turned and tilted, the circle asked for holds all four corners of the screen, and is the smaller one', async () => {
  for (const bearing of [0, 90, 180, -90]) {
    const app = makeAdsb(), g = ground(app, { bearing, pitch: 60, near: 40, far: 150 }), q = await asks(app);
    const reach = p => Math.max(...g.corners.map(c => p.distanceTo(c))) / 1852;
    assert.ok(reach(g.at(q)) <= q.nm + 0.05, `bearing ${bearing}: ${q.nm} NM reaches the farthest corner, ${reach(g.at(q)).toFixed(1)}`);
    assert.ok(q.nm < reach(g.at({ lat: 40, lng: -100 })) - 10, `bearing ${bearing}: less than around the map center`);
    assert.equal(q.note, '');
  }
});

test('ADS-B: a view larger than a network answers for keeps its near corners and says what is asked for', async () => {
  const app = makeAdsb(), g = ground(app, { pitch: 60, near: 100, far: 900 }), q = await asks(app);
  assert.equal(q.nm, 250);
  g.corners.slice(2).forEach(c => assert.ok(g.at(q).distanceTo(c) / 1852 <= 250.05, 'a near corner is inside'));
  assert.equal(q.note, '250 NM around the near part of the view');
});

test('ADS-B: a network is asked from the zoom that is shown, a hill in the middle of a 3D map notwithstanding', () => {
  const { MB } = makeAdsb(), src = { id: 'adsbfi' }, from = MB.adsb.minZoomFor(src.id);
  MB.map.getZoom = () => from - 0.004;
  MB.chosenZoom = () => from;
  assert.equal(MB.adsb.zoomedOut(src), false);
  MB.chosenZoom = () => from - 0.25;
  assert.equal(MB.adsb.zoomedOut(src), true);
});
