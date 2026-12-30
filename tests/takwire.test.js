'use strict';
// The seam between the page and the link: every event js/cot.js can make for an object of the project, handed to the
// desktop link's own writer (electron/tak.js) exactly as MB.tak hands it over, and read back with js/cot.js as the
// device at the other end reads it. The page decides what to send and the link writes the XML, so a value the one
// allows and the other refuses would show up here and nowhere else: tests/cot.test.js never sees the writer, and
// tests/tak.test.js never sees what the page really sends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x === undefined ? null : x));

/* ---------------------------------------------------------------- the page's mapping, with no map */
function pageCot() {
  const MB = { escapeHtml: s => String(s), emit: () => {} };
  const ctx = { window: { MB }, console, Date, Math, setTimeout, clearTimeout, TextDecoder, TextEncoder, Blob, DecompressionStream, Promise };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/fileimports.js', 'js/cot.js']) vm.runInContext(read(f), ctx, { filename: f });
  MB.toast = () => {};
  return MB.cot;
}

/* ---------------------------------------------------------------- the desktop link's writer, with no Electron */
function linkWriter() {
  const electron = {
    app: { getPath: () => path.join(ROOT, 'tests'), isPackaged: true },
    ipcMain: { handle() {}, on() {} }, dialog: {},
    safeStorage: { isEncryptionAvailable: () => false, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
    BrowserWindow: { fromWebContents: () => null }, shell: {}, net: {}
  };
  const load = Module._load;
  Module._load = function (req) { if (req === 'electron') return electron; return load.apply(this, arguments); };
  try { return require('../electron/tak')._test; } finally { Module._load = load; }
}

const C = pageCot();
const T = linkWriter();
const now = Date.UTC(2026, 0, 2, 12, 0, 0);
const style = o => Object.assign({ color: '#ff0000', weight: 3, opacity: 1, fillColor: '#00ff00', fillOpacity: 0.3, fill: true, textColor: '#0000ff' }, o || {});

// One object of each kind, as MB.serializeFeature gives it.
const OBJECTS = {
  marker: { id: 'o1', type: 'marker', name: 'Spot', style: style(), latlng: [10.5, -20.25] },
  text: { id: 'o2', type: 'text', name: '', text: 'Hello & <b>bold</b>', style: style(), latlng: [10.5, -20.25] },
  line: { id: 'o3', type: 'line', name: 'A line', style: style(), latlngs: [[10.5, -20.25], [10.6, -20.15]] },
  ink: { id: 'o4', type: 'ink', name: '', style: style(), latlngs: [[10.5, -20.25], [10.55, -20.2], [10.6, -20.15]] },
  'measure-line': { id: 'o5', type: 'measure-line', name: '', style: style(), latlngs: [[10.5, -20.25], [10.6, -20.15]] },
  polygon: { id: 'o6', type: 'polygon', name: 'Area', style: style(), latlngs: [[[10.5, -20.25], [10.5, -20.15], [10.6, -20.15]]] },
  'measure-area': { id: 'o7', type: 'measure-area', name: '', style: style(), latlngs: [[[10.5, -20.25], [10.5, -20.15], [10.6, -20.15]]] },
  rectangle: { id: 'o8', type: 'rectangle', name: 'Box', style: style(), latlngs: [[[10.5, -20.25], [10.5, -20.15], [10.6, -20.15], [10.6, -20.25]]] },
  circle: { id: 'o9', type: 'circle', name: 'Ring', style: style(), latlng: [10.5, -20.25], radius: 250 }
};
// What MB.tak does with an object: the event, then the wire the bridge is handed (js/tak.js: send).
const wireOf = (d, ctx) => C.wire(C.fromFeature(d, Object.assign({ projectId: 'P1', now }, ctx || {})), now);
// ...and what the link writes for it, as the server would see it.
function written(wire) {
  const out = T.eventXml(wire, now);
  assert.ok(!out.error, 'the link refused what the page sent: ' + out.error + ' - ' + JSON.stringify(wire).slice(0, 300));
  return out.xml;
}
const back = xml => { const r = C.parse(xml); assert.equal(r.events.length, 1, 'one event: ' + xml.slice(0, 120)); return C.read(r.events[0], now); };

test('every kind of object goes out as one event the link writes, and comes back as the same thing', () => {
  const kinds = {};
  for (const [what, d] of Object.entries(OBJECTS)) {
    const wire = wireOf(d);
    const xml = written(wire);
    // one event, and the declaration the stream is framed on
    assert.equal((xml.match(/<event\b/g) || []).length, 1, what + ': one event');
    assert.equal((xml.match(/<\/event>/g) || []).length, 1, what);
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>\n<event version="2\.0"/, what);
    const r = back(xml);
    assert.ok(r.item, what + ': the other device reads an object, not ' + JSON.stringify(r));
    const it = r.item;
    assert.equal(it.uid, wire.uid, what + ': the same uid went out and came back');
    assert.equal(it.type, wire.type, what + ': and the same type');
    assert.ok(Math.abs(it.lat - wire.lat) < 1e-6 && Math.abs(it.lon - wire.lon) < 1e-6, what + ': and the same point');
    kinds[what] = it.kind;
  }
  assert.deepEqual(kinds, {
    marker: 'marker', text: 'marker', line: 'line', ink: 'line', 'measure-line': 'line',
    polygon: 'polygon', 'measure-area': 'polygon', rectangle: 'rectangle', circle: 'circle'
  }, 'each kind is read as what it is');
});

test('the name, the words, the colors and the geometry survive the trip', () => {
  // a marker: its name is its callsign, its color the dot's color
  const marker = back(written(wireOf(OBJECTS.marker))).item;
  assert.equal(marker.name, 'Spot');
  assert.equal(marker.color, '#ff0000');
  // a text box: its words are the callsign, markup and all, as text
  const text = back(written(wireOf(OBJECTS.text))).item;
  assert.equal(text.name, 'Hello & <b>bold</b>', 'the words come back as they were written');
  assert.equal(text.color, '#0000ff', 'in the color of the words');
  // a line: its points, its color and its width
  const line = back(written(wireOf(OBJECTS.line))).item;
  assert.deepEqual(plain(line.latlngs), [[10.5, -20.25], [10.6, -20.15]]);
  assert.equal(line.color, '#ff0000');
  assert.equal(line.weight, 3);
  // a polygon: its ring (the repeated closing point is dropped on the way in) and its fill
  const poly = back(written(wireOf(OBJECTS.polygon))).item;
  assert.deepEqual(plain(poly.latlngs), [[10.5, -20.25], [10.5, -20.15], [10.6, -20.15]]);
  assert.equal(poly.fill, '#00ff00');
  assert.ok(Math.abs(poly.fillOpacity - 0.3) < 0.01, 'and how much of it shows: ' + poly.fillOpacity);
  // a rectangle: its four corners, in the order they were drawn
  const rect = back(written(wireOf(OBJECTS.rectangle))).item;
  assert.deepEqual(plain(rect.latlngs), [[10.5, -20.25], [10.5, -20.15], [10.6, -20.15], [10.6, -20.25]]);
  // a circle: its middle and its radius
  const circle = back(written(wireOf(OBJECTS.circle))).item;
  assert.equal(circle.radius, 250);
  assert.equal(circle.color, '#ff0000');
  // the object's own fields are its remarks, and come back as such
  const withFields = Object.assign({}, OBJECTS.marker, { attrs: { Status: 'ok', Remarks: 'on the ridge' } });
  const fields = back(written(wireOf(withFields))).item;
  assert.match(fields.remarks, /on the ridge/);
  assert.match(fields.remarks, /Status: ok/);
});

test('nothing the page may send is refused by the link for a reason it could not say', () => {
  const hostile = '</event><event uid="evil"/>& "\'<script>';
  const long = 'x'.repeat(8000);
  const many = Array.from({ length: 4000 }, (_, i) => [10 + i / 100000, -20 + i / 100000]);
  const odd = 'tab\there\nnewline \u0001\u0007 \ud83d\ude42 \ufffe end';
  const cases = {
    'markup everywhere': Object.assign({}, OBJECTS.marker, { name: hostile, attrs: { [hostile]: hostile, Remarks: hostile } }),
    'remarks past every limit': Object.assign({}, OBJECTS.polygon, { name: long, attrs: { Remarks: long, Note: long } }),
    'characters XML cannot carry': Object.assign({}, OBJECTS.marker, { name: odd, attrs: { Remarks: odd } }),
    'more points than one event may hold': Object.assign({}, OBJECTS.line, { latlngs: many }),
    'a ring of as many': Object.assign({}, OBJECTS.polygon, { latlngs: [many] }),
    'a text of markup': Object.assign({}, OBJECTS.text, { text: hostile }),
    'a circle of the whole world': Object.assign({}, OBJECTS.circle, { radius: 1e9 }),
    'a type and uid from somebody else': Object.assign({}, OBJECTS.marker, { tak: { uid: hostile.slice(0, 60), type: 'a-h-G-U-C-F' } }),
    // an event may carry any type at all; what is sent has to be one the link lets out, or the send would come
    // back refused with nothing the user could do about it
    'a type no link lets out': Object.assign({}, OBJECTS.marker, { tak: { uid: 'THEIRS-1', type: 'a-F-G-U-C' } }),
    'a shape with somebody\'s marker type': Object.assign({}, OBJECTS.polygon, { tak: { uid: 'THEIRS-2', type: 'b-m-point' } }),
    'no style at all': { id: 'o10', type: 'marker', name: '', style: {}, latlng: [0, 0] },
    'the far side of the antimeridian': Object.assign({}, OBJECTS.line, { latlngs: [[10, 179.9], [10, 180.2]] })
  };
  for (const [what, d] of Object.entries(cases)) {
    const wire = wireOf(d);
    const xml = written(wire); // (written() says which case it was if the link refuses it)
    assert.equal((xml.match(/<event\b/g) || []).length, 1, what + ': still one event');
    assert.ok(Buffer.byteLength(xml) <= T.LIMITS.MAX_SEND, what + ': within what may be sent');
    assert.ok(!/<script>/.test(xml), what + ': markup is text');
    const r = back(xml);
    assert.ok(r.item, what + ': and the other device reads it: ' + JSON.stringify(r));
  }
});

test('the two events the page sends by itself are written too: a position and a removal', () => {
  const pos = C.position({
    uid: 'GenGIS-0123456789abcdef', type: 'a-f-G-U-C', callsign: 'RANGER-7 <b>', lat: 10.5, lon: -20.25, ce: 7.5,
    course: 361.5, speed: 4.25, team: 'Cyan', role: 'Team Lead', remarks: 'Position 5 min old', staleS: 30,
    how: 'm-g', now, version: '0.21.4'
  });
  const it = back(written(C.wire(pos, now))).item;
  assert.equal(it.kind, 'contact');
  assert.equal(it.name, 'RANGER-7 <b>');
  assert.equal(it.team, 'Cyan');
  assert.equal(it.role, 'Team Lead');
  assert.ok(Math.abs(it.course - 1.5) < 0.01, 'a course past 360 comes back inside it: ' + it.course);
  assert.equal(it.speed, 4.25);
  const del = back(written(C.wire(C.deleteEvent('ATAK-9', now), now)));
  assert.equal(del.remove, 'ATAK-9', 'a removal names the object and nothing else');
  // a position with no accuracy and no course: nothing is written as a zero
  const bare = C.position({ uid: 'u', type: 'a-f-G-U-C', callsign: '', lat: 0, lon: 0, ce: null, course: null, speed: null, staleS: 30, now });
  const xml = written(C.wire(bare, now));
  assert.match(xml, /ce="9999999\.0"/, 'an accuracy nobody knows is unknown: ' + xml);
  const read = back(xml).item;
  assert.equal(read.course, null);
  assert.equal(read.speed, null);
});

test('what the page may not send, the link refuses by its code and not by a sentence', () => {
  const wire = wireOf(OBJECTS.marker);
  const as = extra => T.eventXml(Object.assign({}, wire, extra), now).error;
  assert.equal(as({ type: 't-x-takp-q' }), 'bad_event', 'protocol types are the link\'s own business');
  assert.equal(as({ type: 'b-t-f' }), 'bad_event', 'and chat is not ours to write');
  assert.equal(as({ uid: 'a\u0001b' }), 'bad_event');
  assert.equal(as({ staleS: 4 }), 'bad_event');
  assert.equal(as({ lat: 91 }), 'bad_event');
  assert.equal(as({ how: 'not a how' }), 'bad_event');
  assert.equal(as({ detail: [{ name: 'event', attrs: {}, kids: [], text: '' }] }), 'bad_event');
  // and every one of those is a code js/tak.js has words for
  const words = read('js/tak.js');
  for (const code of ['rate', 'busy', 'too_large', 'bad_event']) assert.ok(words.includes("'" + code + "'"), 'js/tak.js says what ' + code + ' means');
});

test('the limits the page reads events by and the ones the link sends by are the same numbers', () => {
  assert.equal(C.LIMITS.event, T.LIMITS.MAX_EVENT, 'one event, as read and as received');
  assert.ok(T.LIMITS.MAX_SEND <= C.LIMITS.event, 'and nothing may be sent that could not be read back');
  // the Android link carries the same numbers (android-src/TakPlugin.java), which no test here can run
  const java = read('android-src/TakPlugin.java');
  assert.match(java, new RegExp('MAX_EVENT = ' + T.LIMITS.MAX_EVENT));
  assert.match(java, new RegExp('MAX_SEND = ' + T.LIMITS.MAX_SEND));
  assert.match(java, new RegExp('RATE = ' + T.LIMITS.RATE + ', BURST = ' + T.LIMITS.BURST));
});
