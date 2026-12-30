'use strict';
// Cursor on Target (js/cot.js): every kind of TAK event read as an object and written back, data packages read and
// written byte by byte, and what hostile input costs. Every fixture here is written for GenGIS (no file, schema or
// example is copied from the TAK repositories, and no real position, name or device is used).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const { counting } = require('./counting');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ---------------------------------------------------------------- the readers, with no map
 * js/cot.js over js/util.js and js/fileimports.js (the XML and zip readers it uses), as the app loads them. */
function load(count) {
  const MB = { escapeHtml: s => String(s), emit: () => {} };
  const toasts = [];
  const ctx = {
    window: { MB }, console, Date, Math, setTimeout, clearTimeout,
    TextDecoder, TextEncoder, Blob, DecompressionStream, Promise
  };
  vm.createContext(ctx);
  if (count) MB.steps = counting(ctx);
  for (const f of ['js/util.js', 'js/fileimports.js', 'js/cot.js']) vm.runInContext(read(f), ctx, { filename: f });
  MB.toast = t => toasts.push(t); // (util.js brings the real one, which wants a page)
  return { MB, C: MB.cot, toasts };
}
const { MB, C } = load();
const now = Date.UTC(2026, 0, 2, 12, 0, 0);
const iso = ms => new Date(ms).toISOString();
// What the module answers is made inside its sandbox, so it is compared as plain data (as tests/fileimports.test.js
// does): an array from there is not an Array of this realm.
const plain = x => JSON.parse(JSON.stringify(x === undefined ? null : x));

/* ---------------------------------------------------------------- fixtures (written here, not copied) */

// One event as a TAK client writes it: attributes of its own, a point, and whatever detail is given.
function event(o, detail) {
  const a = Object.assign({ version: '2.0', uid: 'GG-1', type: 'a-f-G-U-C', how: 'h-e', time: iso(now), start: iso(now), stale: iso(now + 3600000) }, o);
  const p = Object.assign({ lat: 10.5, lon: -20.25, hae: '9999999.0', ce: '9999999.0', le: '9999999.0' }, o.point || {});
  delete a.point;
  const attrs = x => Object.keys(x).map(k => ` ${k}='${x[k]}'`).join('');
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n<event${attrs(a)}>\n  <point${attrs(p)}/>\n  <detail>${detail || ''}</detail>\n</event>\n`;
}
const links = pts => pts.map(p => `<link point='${p[0]},${p[1]}'/>`).join('');
const one = (o, detail) => { const r = C.parse(event(o, detail)); assert.equal(r.skipped, 0, 'the fixture is read'); assert.equal(r.events.length, 1); return r.events[0]; };
const item = (o, detail) => { const r = C.read(one(o, detail), now); assert.ok(r.item, 'it is an item: ' + JSON.stringify(r)); return r.item; };

/* ---------------------------------------------------------------- reading each kind */

test('a contact comes with its callsign, course, speed, team and affiliation', () => {
  const it = item({ uid: 'DEV-7', type: 'a-f-G-U-C' },
    "<contact callsign='Ranger 1'/><__group name='Cyan' role='Team Lead'/><track course='361.5' speed='4.25'/><remarks>On the ridge</remarks>");
  assert.equal(it.kind, 'contact');
  assert.equal(it.aff, 'f');
  assert.equal(it.name, 'Ranger 1');
  assert.equal(it.team, 'Cyan');
  assert.equal(it.role, 'Team Lead');
  assert.equal(it.course, 1.5, 'a course over 360 comes back inside the circle');
  assert.equal(it.speed, 4.25);
  assert.equal(it.remarks, 'On the ridge');
  assert.equal(it.color, '#00ffff', 'with no color of its own it takes its team color');
  assert.equal(it.lat, 10.5);
  assert.equal(it.lon, -20.25);
  assert.equal(it.hae, null, '9999999 is "unknown", not a height');
});

test('a negative or impossible speed and a missing course are left unknown', () => {
  const it = item({ type: 'a-h-G' }, "<track course='' speed='-3'/>");
  assert.equal(it.course, null);
  assert.equal(it.speed, null);
  assert.equal(it.aff, 'h');
});

test('a spot marker keeps its color, from a signed ARGB integer', () => {
  const it = item({ type: 'b-m-p-s-m' }, "<contact callsign='Water'/><color argb='-65536'/>");
  assert.equal(it.kind, 'marker');
  assert.equal(it.color, '#ff0000');
  assert.equal(it.opacity, 1);
});

test('a free-form drawing is a line when it is open and a polygon when its ring is closed', () => {
  const open = item({ type: 'u-d-f' }, links([[1, 2], [3, 4], [5, 6]]) + "<strokeColor value='-16711936'/><strokeWeight value='4.0'/>");
  assert.equal(open.kind, 'line');
  assert.deepEqual(plain(open.latlngs), [[1, 2], [3, 4], [5, 6]]);
  assert.equal(open.color, '#00ff00');
  assert.equal(open.weight, 4);
  const closed = item({ type: 'u-d-f' }, links([[1, 2], [3, 4], [5, 6], [1, 2]]) + "<fillColor value='-2147418368'/>");
  assert.equal(closed.kind, 'polygon');
  assert.deepEqual(plain(closed.latlngs), [[1, 2], [3, 4], [5, 6]], 'the repeated first point is dropped');
  assert.equal(closed.fill, '#00ff00');
  assert.equal(closed.fillOpacity, 0.5);
});

test('a rectangle keeps its four corners, a turned one too', () => {
  const turned = [[10, 20], [10.5, 20.9], [9.6, 21.4], [9.1, 20.5]];
  const it = item({ type: 'u-d-r' }, links(turned) + "<contact callsign='Box'/>");
  assert.equal(it.kind, 'rectangle');
  assert.deepEqual(plain(it.latlngs), turned);
});

test('a circle is a circle, and an ellipse becomes a polygon around the same point', () => {
  const circle = item({ type: 'u-d-c-c' }, "<shape><ellipse major='250.5' minor='250.5' angle='360'/></shape><contact callsign='Ring'/>");
  assert.equal(circle.kind, 'circle');
  assert.equal(circle.radius, 250.5);
  assert.equal(circle.latlngs, null);
  const ell = item({ type: 'u-d-c-c' }, "<shape><ellipse major='1000' minor='500' angle='45'/></shape>");
  assert.equal(ell.kind, 'polygon');
  assert.equal(ell.latlngs.length, 72);
  ell.latlngs.forEach(p => {
    assert.ok(Math.abs(p[0] - 10.5) < 0.02 && Math.abs(p[1] + 20.25) < 0.02, 'the ring stays around the center');
  });
  // major and minor are radii in meters, so the ring reaches 1000 m along the major axis and 500 m across it.
  const far = ell.latlngs.map(p => Math.hypot((p[0] - 10.5) * 111320, (p[1] + 20.25) * 111320 * Math.cos(10.5 * Math.PI / 180)));
  assert.ok(Math.abs(Math.max(...far) - 1000) < 5, 'the longest radius is the major, in meters: ' + Math.max(...far));
  assert.ok(Math.abs(Math.min(...far) - 500) < 5, 'the shortest is the minor: ' + Math.min(...far));
});

test('telestration is read as one line per part, one level of nesting only', () => {
  const inner = a => event({ uid: 'part-' + a, type: 'u-d-f' }, links([[1 + a, 2], [1 + a, 3], [1 + a, 4]]))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;');
  const it = item({ type: 'u-d-f-m' }, `<link line='${inner(0)}'/><link line='${inner(1)}'/><contact callsign='Freehand'/>`);
  assert.equal(it.kind, 'line');
  assert.equal(it.latlngs.length, 2, 'two parts');
  assert.deepEqual(plain(it.latlngs)[0], [[1, 2], [1, 3], [1, 4]]);
  assert.deepEqual(plain(it.latlngs)[1], [[2, 2], [2, 3], [2, 4]]);
  assert.equal(it.name, 'Freehand');
});

test('a range-and-bearing line is meters and degrees true, whatever units it names', () => {
  // ATAK writes the range as a distance in meters and the bearing as a bearing from true north
  // (RangeAndBearingMapItem.toCot: GeoCalculations.distanceTo / bearingTo); <rangeUnits>, <bearingUnits> and
  // <northRef> come from its own display settings, so they say nothing about the two numbers.
  const m = item({ type: 'u-rb-a' }, "<range value='1000'/><bearing value='90'/><rangeUnits value='1'/><bearingUnits value='0'/>");
  assert.equal(m.kind, 'line');
  assert.equal(m.latlngs.length, 2);
  assert.deepEqual(plain(m.latlngs[0]), [10.5, -20.25]);
  assert.ok(m.latlngs[1][1] > -20.25, 'a bearing of 90 goes east');
  assert.ok(Math.abs(m.latlngs[1][0] - 10.5) < 0.001, 'and hardly north');
  assert.equal(m.attrs['Range (m)'], 1000);
  assert.equal(m.attrs['Bearing (true)'], 90);
  const other = item({ type: 'u-rb-a' }, "<range value='1000'/><bearing value='90'/><rangeUnits value='0'/><bearingUnits value='1'/><northRef value='1'/>");
  assert.equal(other.attrs['Range (m)'], 1000, 'the units the user reads it in change nothing');
  assert.equal(other.attrs['Bearing (true)'], 90);
  assert.deepEqual(plain(other.latlngs), plain(m.latlngs));
  const far = item({ type: 'u-rb-a' }, "<range value='1e30'/><bearing value='90'/>");
  assert.equal(far.attrs['Range (m)'], 20015086, 'and no line reaches further than half the world');
  assert.deepEqual(plain(C.read(one({ type: 'u-rb-a' }, "<range value='1000'/>"), now)), { ignored: 'other' }, 'without a bearing there is no line');
});

test('a route becomes a line, with its checkpoints as fields', () => {
  const it = item({ type: 'b-m-r' },
    "<link uid='w1' callsign='Start' type='b-m-p-w' point='1,2'/><link uid='c1' type='b-m-p-c' point='1.5,2.5'/><link uid='w2' callsign='End' type='b-m-p-w' point='2,3'/><contact callsign='Blue route'/>");
  assert.equal(it.kind, 'line');
  assert.deepEqual(plain(it.latlngs), [[1, 2], [1.5, 2.5], [2, 3]]);
  assert.equal(it.name, 'Blue route');
  assert.deepEqual(plain(Object.keys(it.attrs)), ['Checkpoint 1', 'Checkpoint 2']);
  assert.equal(it.attrs['Checkpoint 2'], 'End');
});

test('a delete event removes the object it names, and nothing without one', () => {
  assert.deepEqual(plain(C.read(one({ type: 't-x-d-d' }, "<link uid='DEV-7' relation='none' type='none'/><_forcedelete/>"), now)), { remove: 'DEV-7' });
  assert.deepEqual(plain(C.read(one({ type: 't-x-d-d' }, ''), now)), { ignored: 'control' });
});

test('control, chat and anything unknown are ignored and said which', () => {
  assert.deepEqual(plain(C.read(one({ type: 't-x-c-t' }, ''), now)), { ignored: 'control' });
  assert.deepEqual(plain(C.read(one({ type: 't-x-takp-v' }, ''), now)), { ignored: 'control' });
  assert.deepEqual(plain(C.read(one({ type: 'b-t-f' }, '<remarks>hello</remarks>'), now)), { ignored: 'chat' });
  assert.deepEqual(plain(C.read(one({ type: 'b-l-x-y' }, ''), now)), { ignored: 'other' });
  assert.deepEqual(plain(C.read(one({ type: 'u-d-f' }, links([[1, 2]])), now)), { ignored: 'other' }, 'a line of one point is no line');
});

test('a point outside the world, or no point at all, is bad', () => {
  assert.deepEqual(plain(C.read(one({ type: 'a-f-G', point: { lat: '91', lon: '0' } }, ''), now)), { ignored: 'bad' });
  assert.deepEqual(plain(C.read(one({ type: 'a-f-G', point: { lat: '0', lon: '181' } }, ''), now)), { ignored: 'bad' });
  assert.deepEqual(plain(C.read(one({ type: 'a-f-G', point: { lat: 'NaN', lon: 'x' } }, ''), now)), { ignored: 'bad' });
  assert.deepEqual(plain(C.read(C.parseOne("<event uid='u' type='a-f-G'><detail/></event>"), now)), { ignored: 'bad' }, 'no <point> at all');
  assert.deepEqual(plain(C.read(null, now)), { ignored: 'bad' });
});

test('the stale time is five minutes from the event when it says nothing usable', () => {
  const late = item({ type: 'a-f-G', stale: iso(now - 1000) }, '');
  assert.equal(late.stale, now + 300000, 'a stale time before the start is no stale time');
  const none = C.parseOne("<event uid='u' type='a-f-G' time='" + iso(now) + "'><point lat='1' lon='2'/></event>");
  assert.equal(C.read(none, now).item.stale, now + 300000);
});

/* ---------------------------------------------------------------- affiliation and colors */

test('every affiliation letter maps to one of the four GenGIS draws', () => {
  const got = {};
  'f a h j k s n u p o .'.split(' ').forEach(c => { got[c] = C.affiliation('a-' + c + '-G-U-C'); });
  assert.deepEqual(got, { f: 'f', a: 'f', h: 'h', j: 'h', k: 'h', s: 'h', n: 'n', u: 'u', p: 'u', o: 'u', '.': 'u' });
  assert.equal(C.affiliation('a-z-G'), 'u', 'a letter nobody knows is unknown');
  assert.equal(C.affiliation('b-m-p-s-m'), null, 'only an atom has one');
  assert.equal(C.affiliation(''), null);
  assert.equal(C.affiliation(null), null);
});

test('colors go out as signed ARGB integers and come back as a color with its opacity', () => {
  assert.equal(C.argb('#ff0000', 1), -65536);
  assert.equal(C.argb('#00ff00', 0.5), -2147418368, 'half of 255 is 128: 0x8000ff00');
  assert.equal(C.argb('#ffffff', 0), 16777215, 'a fully clear color has no alpha byte');
  assert.deepEqual(plain(C.color(-65536)), { color: '#ff0000', opacity: 1 });
  assert.deepEqual(plain(C.color(16711680)), { color: '#ff0000', opacity: 0 });
  assert.deepEqual(plain(C.color(-2147418368)), { color: '#00ff00', opacity: 0.5 });
  assert.deepEqual(plain(C.color(4294901760)), { color: '#ff0000', opacity: 1 }, 'an unsigned integer reads the same');
  assert.equal(C.color('not a number'), null);
  assert.equal(C.color(1e30), null);
  ['#ff0000', '#00ff00', '#123456'].forEach(c => assert.equal(C.color(C.argb(c, 1)).color, c, 'round trip ' + c));
});

test('the team names are the fourteen a TAK client offers', () => {
  const names = ['White', 'Yellow', 'Orange', 'Magenta', 'Red', 'Maroon', 'Purple', 'Dark Blue', 'Blue', 'Cyan', 'Teal', 'Green', 'Dark Green', 'Brown'];
  names.forEach(n => assert.match(String(C.teamColor(n)), /^#[0-9a-f]{6}$/, n));
  assert.equal(C.teamColor('cyan'), C.teamColor('Cyan'), 'the name is read whatever its case');
  assert.equal(C.teamColor('Chartreuse'), null);
  assert.equal(C.teamColor('__proto__'), null, 'and no name reaches what every object has');
});

/* ---------------------------------------------------------------- writing */

test('an event is written as one well-formed event, with every string escaped', () => {
  const ev = C.position({ uid: 'GenGIS-1', callsign: '<script>alert(1)</script>', team: 'Cyan & Co', role: 'Team "Lead"',
    lat: 10.5, lon: -20.25, ce: 7, course: 90, speed: 2, remarks: "it's <b>here</b>", staleS: 60, now, version: '1.0' });
  const xml = C.toXml(ev);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>\n<event version="2\.0"/);
  assert.ok(!/<script>/.test(xml), 'markup in a callsign is text');
  assert.match(xml, /callsign="&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(xml, /name="Cyan &amp; Co"/);
  assert.match(xml, /role="Team &quot;Lead&quot;"/);
  assert.match(xml, /<remarks>it&apos;s &lt;b&gt;here&lt;\/b&gt;<\/remarks>/);
  // it reads back as itself
  const back = C.parse(xml);
  assert.equal(back.skipped, 0);
  assert.equal(back.events.length, 1);
  const it = C.read(back.events[0], now).item;
  assert.equal(it.name, '<script>alert(1)</script>');
  assert.equal(it.team, 'Cyan & Co');
  assert.equal(it.remarks, "it's <b>here</b>");
  assert.equal(it.course, 90);
  assert.equal(it.speed, 2);
});

test('characters XML has no place for are dropped, and a name that is not a name is left out', () => {
  const ev = C.position({ uid: 'a\u0000b', callsign: 'Bell\u0007', lat: 1, lon: 2, now });
  ev.detail.push({ name: '><script src="x">', attrs: { 'a="b': 'x' }, kids: [], text: '' });
  const xml = C.toXml(ev);
  assert.match(xml, /uid="ab"/);
  assert.match(xml, /callsign="Bell"/);
  assert.ok(!/script/.test(xml), 'an element whose name is not a name is left out: ' + xml);
  assert.ok(!/a="b/.test(xml));
  assert.equal(C.parse(xml).skipped, 0, 'what it writes is always readable');
});

test('a delete event names the object and forces it, whatever the uid holds', () => {
  const ev = C.deleteEvent('ab\u0000<x>', now);
  assert.equal(ev.type, 't-x-d-d');
  const xml = C.toXml(ev);
  assert.match(xml, /<link uid="ab&lt;x&gt;" relation="none" type="none"\/>/);
  assert.match(xml, /<_forcedelete\/>/);
  assert.deepEqual(plain(C.read(C.parseOne(xml), now)), { remove: 'ab<x>' });
});

test('the wire form counts the stale time in seconds from now, within bounds', () => {
  const ev = C.position({ uid: 'u', lat: 1, lon: 2, staleS: 60, now });
  assert.equal(C.wire(ev, now).staleS, 60);
  assert.equal(C.wire(Object.assign({}, ev, { stale: now - 100000 }), now).staleS, 5, 'never less than 5 seconds');
  assert.equal(C.wire(Object.assign({}, ev, { stale: now + 1e12 }), now).staleS, 2592000, 'never more than 30 days');
  const w = C.wire(ev, now);
  assert.deepEqual(Object.keys(w).sort(), ['ce', 'detail', 'hae', 'how', 'lat', 'le', 'lon', 'staleS', 'type', 'uid'].sort());
  assert.equal(w.lat, 1);
  assert.equal(C.wire(C.position({ uid: 'u', lat: 1, lon: 2, ce: 7, staleS: 60, now }), now).ce, 7, 'the accuracy goes with it');
  const bad = C.wire({ uid: 'u', type: 'a-f-G', lat: 999, lon: 999, hae: NaN, ce: 'x', stale: now + 60000 }, now);
  assert.equal(bad.lat, 0, 'a position out of the world is never sent as it is');
  assert.equal(bad.lon, 0);
  assert.equal(bad.hae, null, 'and a height that is not a number is unknown');
  assert.equal(bad.ce, null);
});

/* ---------------------------------------------------------------- objects out, items in */

const styleOf = o => Object.assign({ color: '#ff8800', weight: 3, opacity: 1, dash: 'solid', fill: true, fillColor: '#ff8800', fillOpacity: 0.25 }, o || {});
const OBJECTS = {
  marker: { id: 'o1', type: 'marker', name: 'Camp', latlng: [10.5, -20.25], style: styleOf(), attrs: { Note: 'dry' } },
  text: { id: 'o2', type: 'text', name: '', text: 'Here be <dragons>', latlng: [11, -20], style: styleOf() },
  line: { id: 'o3', type: 'line', name: 'Track', latlngs: [[1, 2], [3, 4], [5, 6]], style: styleOf() },
  ink: { id: 'o4', type: 'ink', name: '', latlngs: [[1, 2], [1.1, 2.1]], style: styleOf() },
  'measure-line': { id: 'o5', type: 'measure-line', name: '', latlngs: [[1, 2], [2, 3]], style: styleOf() },
  polygon: { id: 'o6', type: 'polygon', name: 'Field', latlngs: [[[1, 2], [3, 4], [5, 2]]], style: styleOf() },
  'measure-area': { id: 'o7', type: 'measure-area', name: '', latlngs: [[[1, 2], [3, 4], [5, 2]]], style: styleOf() },
  rectangle: { id: 'o8', type: 'rectangle', name: 'Box', latlngs: [[[10, 20], [10.5, 20.9], [9.6, 21.4], [9.1, 20.5]]], style: styleOf() },
  circle: { id: 'o9', type: 'circle', name: 'Ring', latlng: [10.5, -20.25], radius: 250.5, style: styleOf() }
};

test('every kind of object goes out as the TAK type for it, and pictures do not go at all', () => {
  const t = k => C.fromFeature(OBJECTS[k], { projectId: 'P1', now }).type;
  assert.equal(t('marker'), 'b-m-p-s-m');
  assert.equal(t('text'), 'b-m-p-s-m');
  assert.equal(t('line'), 'u-d-f');
  assert.equal(t('ink'), 'u-d-f');
  assert.equal(t('measure-line'), 'u-d-f');
  assert.equal(t('polygon'), 'u-d-f');
  assert.equal(t('measure-area'), 'u-d-f');
  assert.equal(t('rectangle'), 'u-d-r');
  assert.equal(t('circle'), 'u-d-c-c');
  assert.equal(C.fromFeature({ id: 'x', type: 'svg', latlng: [1, 2], svg: { svgId: 's1' }, style: styleOf() }, { projectId: 'P1', now }), null);
  assert.equal(C.fromFeature({ id: 'x', type: 'line', latlngs: [[1, 2]], style: styleOf() }, { projectId: 'P1', now }), null, 'a line of one point has no shape');
  assert.equal(C.fromFeature(null, {}), null);
});

test('an outgoing event is named after the project and the object; a contact never goes out under its own uid', () => {
  assert.equal(C.fromFeature(OBJECTS.marker, { projectId: 'P1', now }).uid, 'GenGIS-P1-o1');
  const marker = Object.assign({}, OBJECTS.marker, { tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  const ev = C.fromFeature(marker, { projectId: 'P1', now });
  assert.equal(ev.uid, 'ATAK-9', 'a marker keeps the uid it came with');
  assert.equal(ev.type, 'b-m-p-s-m');
  // A contact is somebody's own device. Sending it back under their uid would overwrite the real one everywhere.
  const contact = Object.assign({}, OBJECTS.marker, { tak: { uid: 'ANDROID-1234', type: 'a-f-G-U-C' } });
  const out = C.fromFeature(contact, { projectId: 'P1', now });
  assert.equal(out.uid, 'GenGIS-P1-o1', 'a copy of a contact goes out as ours');
  assert.equal(out.type, 'a-f-G-U-C', 'with the type it came with');
  const wrong = Object.assign({}, OBJECTS.polygon, { tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  assert.equal(C.fromFeature(wrong, { projectId: 'P1', now }).type, 'u-d-f', 'a type that no longer says what it is, is not kept');
});

test('a type no link would let out is not kept: the object goes out as the type for its kind', () => {
  // The native links (electron/tak.js, TakPlugin.java) take one of a fixed list of types and refuse the rest. An
  // event read here may carry anything, so what is kept has to be on that list, or the send would come back
  // refused with nothing to be done about it.
  const out = (kind, type) => C.fromFeature(Object.assign({}, OBJECTS[kind], { tak: { uid: 'THEIRS-1', type } }), { projectId: 'P1', now });
  for (const type of ['a-F-G-U-C', 'a-f', 'b-m-point', 'b-m-p-s-m!', 'A-f-G', 'u-d-f ', '']) {
    assert.equal(out('marker', type).type, 'b-m-p-s-m', JSON.stringify(type) + ' is no type to send');
  }
  // ...and what it came as still decides whose object it is: a copy of somebody's position goes out as ours,
  // whatever we then send it as.
  for (const type of ['a-F-G-U-C', 'a-f', 'A-f-G']) assert.equal(out('marker', type).uid, 'GenGIS-P1-o1', type);
  for (const type of ['b-m-point', '']) assert.equal(out('marker', type).uid, 'THEIRS-1', 'a marker keeps its uid: ' + JSON.stringify(type));
  for (const type of ['a-f-G-U-C', 'a-.-X', 'b-m-p', 'b-m-p-s-m']) {
    assert.equal(out('marker', type).type, type, type + ' is one a link lets out');
  }
  assert.equal(out('circle', 'u-d-c-c').type, 'u-d-c-c');
  assert.equal(out('line', 'u-d-f').type, 'u-d-f');
});

test('shapes go out stale in a day and markers in a week, both kept on the device that gets them', () => {
  const shape = C.fromFeature(OBJECTS.polygon, { projectId: 'P1', now });
  assert.equal(shape.stale - shape.time, 86400000);
  const marker = C.fromFeature(OBJECTS.marker, { projectId: 'P1', now });
  assert.equal(marker.stale - marker.time, 7 * 86400000);
  assert.match(C.toXml(shape), /<archive\/>/);
  assert.match(C.toXml(marker), /<archive\/>/);
});

// Every object type, out as an event, written, read back, and made into an object again.
test('a round trip: object -> event -> text -> event -> item -> object', () => {
  for (const kind of Object.keys(OBJECTS)) {
    const d = OBJECTS[kind];
    const ev = C.fromFeature(d, { projectId: 'P1', now });
    assert.ok(ev, kind + ' goes out');
    const parsed = C.parse(C.toXml(ev));
    assert.equal(parsed.skipped, 0, kind + ': its text is readable');
    const r = C.read(parsed.events[0], now);
    assert.ok(r.item, kind + ': it comes back as an item');
    const back = C.toFeature(r.item, styleOf());
    assert.ok(back, kind + ': and as an object');
    assert.equal(back.tak.uid, ev.uid, kind + ': which remembers the event it is');
    assert.equal(back.tak.type, ev.type);
    assert.equal(back.id, undefined, kind + ': and gets its id and layer where it lands');
    assert.equal(back.layerId, undefined);
    assert.equal(back.style.color, '#ff8800', kind + ': its color survives the trip');
    if (kind === 'circle') { assert.equal(back.type, 'circle'); assert.equal(Math.round(back.radius), 251); }
    else if (kind === 'rectangle') {
      assert.equal(back.type, 'rectangle');
      assert.deepEqual(plain(back.latlngs), [[[10, 20], [10.5, 20.9], [9.6, 21.4], [9.1, 20.5]]], 'a turned rectangle keeps its corners');
    } else if (kind === 'polygon' || kind === 'measure-area') {
      assert.equal(back.type, 'polygon', kind + ' comes back as a polygon');
      assert.deepEqual(plain(back.latlngs), [[[1, 2], [3, 4], [5, 2]]]);
    } else if (kind === 'marker' || kind === 'text') assert.equal(back.type, 'marker');
    else { assert.equal(back.type, 'line'); assert.deepEqual(plain(back.latlngs), d.latlngs); }
  }
});

test('a text goes out as a spot marker that says what it says', () => {
  const ev = C.fromFeature(OBJECTS.text, { projectId: 'P1', now });
  const it = C.read(C.parseOne(C.toXml(ev)), now).item;
  assert.equal(it.name, 'Here be <dragons>');
  assert.equal(it.kind, 'marker');
});

test('an object\'s fields go out as remarks, and come back as fields', () => {
  const ev = C.fromFeature(OBJECTS.marker, { projectId: 'P1', now });
  assert.match(C.toXml(ev), /<remarks>Note: dry<\/remarks>/);
  const back = C.toFeature(C.read(C.parseOne(C.toXml(ev)), now).item, styleOf());
  assert.equal(back.attrs.Remarks, 'Note: dry');
});

test('an item\'s height is a field that says what it is, never a converted one', () => {
  const it = item({ type: 'b-m-p-s-m', point: { lat: 1, lon: 2, hae: '123.45' } }, "<contact callsign='High'/>");
  assert.equal(it.hae, 123.45);
  assert.equal(C.toFeature(it, styleOf()).attrs['HAE (m)'], 123.5);
});

test('nothing from an event can reach what every object has', () => {
  const it = item({ type: 'b-m-p-s-m' }, "<contact callsign='x'/><__proto__ polluted='yes'/>");
  it.attrs.__proto__ = 'no'; // eslint-disable-line no-proto
  it.attrs.constructor = 'neither';
  const d = C.toFeature(it, styleOf());
  assert.equal({}.polluted, undefined);
  assert.equal({}.zzz, undefined);
  assert.ok(!d.attrs || !Object.values(d.attrs).includes('no'), 'a field named __proto__ is not copied');
  const ev = C.fromFeature({ id: 'x', type: 'marker', latlng: [1, 2], style: styleOf(), attrs: JSON.parse('{"__proto__":"bad","constructor":"worse","ok":"yes"}') }, { projectId: 'P', now });
  assert.match(C.toXml(ev), /ok: yes/);
  assert.equal({}.bad, undefined);
});

/* ---------------------------------------------------------------- hostile input */

const big = (n, s) => new Array(n + 1).join(s);

test('a DOCTYPE with an internal subset is skipped and its entities are never expanded', () => {
  const xml = '<?xml version="1.0"?>\n<!DOCTYPE event [\n<!ENTITY xxe SYSTEM "file:///etc/passwd">\n<!ENTITY lol "ha">\n]>\n'
    + "<event uid='x' type='b-m-p-s-m' time='" + iso(now) + "' start='" + iso(now) + "' stale='" + iso(now + 1000) + "'>"
    + "<point lat='1' lon='2'/><detail><contact callsign='&xxe;&lol;'/><remarks>&xxe;</remarks></detail></event>";
  const r = C.parse(xml);
  assert.equal(r.events.length, 1);
  const it = C.read(r.events[0], now).item;
  assert.equal(it.name, '&xxe;&lol;', 'an entity nobody declared to us stays as it was written');
  assert.equal(it.remarks, '&xxe;');
});

test('a text of a million entities costs its own length and no more', async () => {
  const a = load(true), b = { MB: a.MB };
  const make = n => '<?xml version="1.0"?><!DOCTYPE event [<!ENTITY lol "aaaaaaaaaa">]>'
    + "<event uid='x' type='b-m-p-s-m'><point lat='1' lon='2'/><detail><remarks>" + big(n, '&lol;') + '</remarks></detail></event>';
  const small = await a.MB.steps(() => a.C.parse(make(1000)));
  const large = await a.MB.steps(() => a.C.parse(make(4000)));
  assert.ok(large < small * 8, 'four times the entities is not more than eight times the work: ' + small + ' -> ' + large);
  const got = a.C.parse(make(1000));
  assert.equal(got.events.length, 1);
  assert.ok(a.C.read(got.events[0], now).item.remarks.length <= C.LIMITS.remarks, 'and the remarks are cut to length');
  assert.ok(b.MB, 'the sandbox is its own');
});

test('an event larger than the limit is counted and never parsed, and the next one is still read', () => {
  const huge = event({ uid: 'huge' }, "<remarks>" + big(1, big(300000, 'x')) + '</remarks>');
  const good = event({ uid: 'good', type: 'b-m-p-s-m' }, "<contact callsign='After'/>");
  const t0 = process.hrtime.bigint();
  const r = C.parse(huge + good);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.skipped, 1);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].uid, 'good');
  assert.ok(ms < 2000, 'and it cost a pass over the text: ' + ms + ' ms');
});

test('ten megabytes of one attribute cost one pass, not one per character', async () => {
  const a = load(true);
  const attr = n => event({ uid: 'x', type: 'b-m-p-s-m' }, "<contact callsign='" + big(n, 'x') + "'/>");
  const small = await a.MB.steps(() => a.C.parse(attr(100000)));
  const large = await a.MB.steps(() => a.C.parse(attr(400000)));
  assert.ok(large < small * 8, 'four times the length is not more than eight times the work: ' + small + ' -> ' + large);
  const t0 = process.hrtime.bigint();
  const r = C.parse(attr(10000000));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.events.length, 0, 'such an event is over the limit');
  assert.equal(r.skipped, 1);
  assert.ok(ms < 3000, 'and it was never read: ' + ms + ' ms');
});

test('more points than a shape may have are cut to the limit, and a shape of a hundred thousand is not read at all', () => {
  const pts = n => { const a = []; for (let i = 0; i < n; i++) a.push([(i % 80) + 1, (i % 170) - 80]); return a; };
  const it = item({ type: 'u-d-f' }, links(pts(9000))); // (as many as fit inside one event)
  assert.ok(it.latlngs.length <= C.LIMITS.points, 'at most ' + C.LIMITS.points + ', not ' + it.latlngs.length);
  const t0 = process.hrtime.bigint();
  const r = C.parse(event({ type: 'u-d-f' }, links(pts(100000))));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.deepEqual(plain(r), { events: [], skipped: 1 }, 'such an event is over the size limit');
  assert.ok(ms < 3000, 'and it cost a pass over the text: ' + ms + ' ms');
});

test('fifty events inside one another stay one event, read only so deep', () => {
  let xml = event({ uid: 'inner', type: 'b-m-p-s-m' }, "<contact callsign='Deep'/>");
  for (let i = 0; i < 50; i++) xml = "<event uid='n" + i + "' type='u-d-f-m'><point lat='1' lon='2'/><detail><link>" + xml + '</link></detail></event>';
  const r = C.parse(xml);
  assert.equal(r.events.length, 1, 'one event, however many are nested in it');
  assert.equal(r.events[0].uid, 'n49');
  const depth = n => (n.kids && n.kids.length ? 1 + Math.max(...n.kids.map(depth)) : 1);
  const deepest = Math.max(...r.events[0].detail.map(depth));
  assert.ok(deepest <= C.LIMITS.depth, 'and only ' + C.LIMITS.depth + ' levels of it are kept, not ' + deepest);
});

test('a uid of control characters, or none, means the event is not read at all', () => {
  assert.equal(C.parseOne("<event uid='\u0001\u0002' type='a-f-G'><point lat='1' lon='2'/></event>"), null);
  assert.equal(C.parseOne("<event type='a-f-G'><point lat='1' lon='2'/></event>"), null);
  assert.equal(C.parseOne("<event uid='x'><point lat='1' lon='2'/></event>"), null, 'nor one without a type');
  assert.equal(C.parseOne('not xml at all'), null);
  assert.equal(C.parseOne('<event uid="x" type="a-f-G"'), null, 'nor a tag that never ends');
  assert.equal(C.parseOne(''), null);
  assert.equal(C.parseOne(big(C.LIMITS.event + 1, 'x')), null);
  const long = C.parseOne("<event uid='" + big(500, 'u') + "' type='a-f-G'><point lat='1' lon='2'/></event>");
  assert.equal(long.uid.length, C.LIMITS.uid, 'a uid longer than the limit is cut to it');
});

test('a million little events cost one pass over the text and no more than the cap', () => {
  const ev = "<event uid='u' type='b-m-p-s-m'><point lat='1' lon='2'/><detail/></event>";
  const t0 = process.hrtime.bigint();
  const r = C.parse(big(60000, ev));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.events.length + r.skipped, 60000, 'every one of them is accounted for');
  assert.ok(r.events.length <= C.LIMITS.events);
  assert.ok(ms < 20000, 'in ' + ms + ' ms');
});

/* ---------------------------------------------------------------- zips and data packages */

// A zip written here, byte by byte, so the reader is tested against something other than our own writer. store:
// uncompressed; crc: a wrong checksum on purpose; usize: a lie about how large the entry is unzipped.
function zipOf(entries) {
  const locals = [], centrals = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), raw = Buffer.from(e.data);
    const data = e.store ? raw : zlib.deflateRawSync(raw), method = e.store ? 0 : 8;
    const crc = e.crc === undefined ? zlib.crc32(raw) : e.crc;
    const usize = e.usize === undefined ? raw.length : e.usize;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    centrals.push(ch, name);
    off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  const count = Math.min(entries.length, 65535); // (a zip says how many entries it has in 16 bits)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const manifestXml = (name, zipEntry) => '<?xml version="1.0"?><MissionPackageManifest version="2"><Configuration>'
  + '<Parameter name="uid" value="pkg-1"/><Parameter name="name" value="' + name + '"/></Configuration>'
  + '<Contents><Content ignore="false" zipEntry="' + (zipEntry || 'x/x.cot') + '"/></Contents></MissionPackageManifest>';
// A file as a picker or a drop hands one over (Blob-backed, so slice() works as the browser's does).
function fileOf(name, data) {
  const b = new Blob([data]);
  return { name, size: b.size, type: '', slice: (a, z) => b.slice(a, z), arrayBuffer: () => b.arrayBuffer(), text: () => b.text() };
}

test('the zip we write is a zip, with the names, the sizes and the checksums in it', () => {
  const bytes = Buffer.from(C.zip([{ name: 'a/b.txt', data: new TextEncoder().encode('hello') }]));
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(6) & 0x0800, 0x0800, 'the names are UTF-8 (flag bit 11)');
  assert.equal(bytes.readUInt32LE(14), zlib.crc32(Buffer.from('hello')), 'CRC-32 of the data');
  assert.equal(bytes.readUInt32LE(18), 5);
  assert.equal(bytes.readUInt32LE(22), 5);
  assert.equal(bytes.subarray(30, 37).toString(), 'a/b.txt');
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, 'and it ends with the end record');
  // and the app's own reader reads it back
  const z = MB.imports.read.zip(bytes);
  assert.deepEqual(plain(z.names), ['a/b.txt']);
  return z.read('a/b.txt').then(b => assert.equal(new TextDecoder().decode(b), 'hello'));
});

test('a data package written here comes back with its name and its events', async () => {
  const evs = Object.keys(OBJECTS).map(k => C.fromFeature(OBJECTS[k], { projectId: 'P1', now }));
  const bytes = C.writePackage(evs, 'Trial run');
  const r = await C.readPackage(bytes);
  assert.equal(r.name, 'Trial run');
  assert.equal(r.connection, false);
  assert.deepEqual(plain(r.skipped), []);
  assert.equal(r.events.length, evs.length);
  assert.deepEqual(plain(r.events.map(e => e.uid)).sort(), plain(evs.map(e => e.uid)).sort());
  const names = MB.imports.read.zip(bytes).names;
  assert.ok(names.includes('MANIFEST/manifest.xml'), 'with a manifest where ATAK looks for it');
  names.filter(n => n !== 'MANIFEST/manifest.xml').forEach(n => assert.match(n, /^[\w.-]+\/[\w.-]+\.cot$/, n));
});

test('a uid that would walk out of the package, or repeat, is given a name that cannot', () => {
  const ev = u => Object.assign(C.fromFeature(OBJECTS.marker, { projectId: 'P', now }), { uid: u });
  const bytes = C.writePackage([ev('../../etc/passwd'), ev('../../etc/passwd'), ev('C:\\boot.ini')], 'x');
  MB.imports.read.zip(bytes).names.forEach(n => {
    assert.ok(!n.includes('..') && !n.includes('\\'), n);
  });
  assert.equal(new Set(MB.imports.read.zip(bytes).names).size, 4, 'every entry has a name of its own');
});

test('an entry with a wrong checksum is still read: the reader does not check CRC-32', async () => {
  const bytes = zipOf([
    { name: 'MANIFEST/manifest.xml', data: manifestXml('Bad CRC') },
    { name: 'x/x.cot', data: event({ uid: 'crc', type: 'b-m-p-s-m' }, "<contact callsign='Still here'/>"), crc: 12345 }
  ]);
  const r = await C.readPackage(bytes);
  assert.equal(r.events.length, 1, 'read as it is (nothing here depends on the checksum)');
  assert.equal(r.name, 'Bad CRC');
});

test('an entry that lies about its size is stopped while it inflates', async () => {
  const bomb = Buffer.alloc(2 * 1024 * 1024, 0x41).toString();
  const bytes = zipOf([
    { name: 'MANIFEST/manifest.xml', data: manifestXml('Bomb') },
    { name: 'x/x.cot', data: bomb, usize: 100 },      // says 100 bytes, inflates to two megabytes
    { name: 'y/y.cot', data: event({ uid: 'after', type: 'b-m-p-s-m' }, "<contact callsign='After'/>") }
  ]);
  const t0 = process.hrtime.bigint();
  const r = await C.readPackage(bytes);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.events.length, 1, 'the one that was honest about itself');
  assert.equal(r.events[0].uid, 'after');
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].why, /too large/);
  assert.ok(ms < 5000, 'and it was stopped at the limit: ' + ms + ' ms');
});

test('an entry declared larger than one event may be is refused before it is read', async () => {
  const bytes = zipOf([
    { name: 'MANIFEST/manifest.xml', data: manifestXml('Large') },
    { name: 'x/x.cot', data: Buffer.alloc(300 * 1024, 0x20).toString() }   // 300 kB: over LIMITS.pkgEntry
  ]);
  const r = await C.readPackage(bytes);
  assert.equal(r.events.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].why, /too large/);
});

test('a package of seventy thousand entries costs bounded time and memory', async () => {
  const entries = [{ name: 'MANIFEST/manifest.xml', data: manifestXml('Many') }];
  for (let i = 0; i < 70000; i++) entries.push({ name: 'e' + i + '/e.cot', data: '<x/>', store: true });
  const bytes = zipOf(entries);
  const t0 = process.hrtime.bigint();
  const r = await C.readPackage(bytes);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.events.length, 0, 'none of them holds an event');
  assert.ok(r.skipped.length <= 500, 'and the reasons are not kept without end: ' + r.skipped.length);
  assert.ok(ms < 20000, 'in ' + ms + ' ms');
});

test('a connection package is known by its names alone, and not one entry of it is read', async () => {
  const bytes = zipOf([
    { name: 'MANIFEST/manifest.xml', data: manifestXml('Server') },
    { name: 'config.pref', data: '<preferences/>' },
    { name: 'truststore-root.p12', data: 'not really a p12' },
    { name: 'x/x.cot', data: event({ uid: 'in-package' }, '') }
  ]);
  const a = load();
  const asked = [];
  const realZip = a.MB.imports.read.zip;
  a.MB.imports.read.zip = buf => { const z = realZip(buf); return Object.assign({}, z, { names: z.names, read: (n, m) => { asked.push(n); return z.read(n, m); } }); };
  const r = await a.C.readPackage(bytes);
  assert.equal(r.connection, true);
  assert.equal(r.events.length, 0);
  assert.deepEqual(asked, [], 'nothing in it was read');
});

test('the sorter tells a data package from any other zip, and gives every file back', async () => {
  const pkg = fileOf('mission.zip', zipOf([{ name: 'manifest/MANIFEST.XML', data: 'x' }, { name: 'MANIFEST/manifest.xml', data: manifestXml('Mixed case') }]));
  const maps = fileOf('sources.zip', zipOf([{ name: 'sources/osm.xml', data: '<customMapSource/>' }]));
  const broken = fileOf('torn.zip', Buffer.from('not a zip at all'));
  const empty = fileOf('empty.zip', Buffer.alloc(0));
  const r = await C.sortPackages([pkg, maps, broken, empty]);
  assert.deepEqual(plain(r.tak.map(f => f.name)), ['mission.zip']);
  assert.deepEqual(plain(r.rest.map(f => f.name)), ['sources.zip', 'torn.zip', 'empty.zip']);
  assert.equal(r.tak.length + r.rest.length, 4, 'every file given comes back once');
});

test('the sorter reads the end of a zip, not the whole of it', async () => {
  const big = Buffer.alloc(8 * 1024 * 1024, 0x41);
  const bytes = zipOf([{ name: 'MANIFEST/manifest.xml', data: manifestXml('Large package') }, { name: 'tiles.bin', data: big, store: true }]);
  const b = new Blob([bytes]);
  const reads = [];
  const file = { name: 'big.zip', size: b.size, slice: (a, z) => { reads.push(z - a); return b.slice(a, z); }, arrayBuffer: () => { reads.push(b.size); return b.arrayBuffer(); } };
  const r = await C.sortPackages([file]);
  assert.equal(r.tak.length, 1);
  assert.ok(reads.length > 0 && reads.every(n => n < 200000), 'it read ' + reads.join(', ') + ' bytes, not the file');
});


/* ---------------------------------------------------------------- the two doors: a layer in, a .zip out
 * The project as much as MB.cot.openFiles and exportPackage touch it (what js/features.js and js/store.js do with
 * the objects has its own cases below). */
function app(extra) {
  const a = load();
  const seen = { layers: [], made: [], commits: [], downloads: [], imports: [], maps: [], fitted: 0 };
  Object.assign(a.MB, {
    featureLayers: {}, groups: {}, state: { projectId: 'P1', projectName: 'My map' },
    currentStyle: styleOf(), defaultStyle: styleOf(),
    batch: fn => fn(), commit: label => seen.commits.push(label), emit: () => {},
    createLayer: name => { const l = { id: 'L' + (seen.layers.length + 1), name }; seen.layers.push(l); a.MB.groups[l.id] = { getBounds: () => ({ isValid: () => true, pad() { return this; } }) }; return l; },
    restoreFeature: d => { seen.made.push(d); const l = { mb: Object.assign({ id: 'f' + seen.made.length }, d) }; a.MB.featureLayers[l.mb.id] = l; return l; },
    serializeFeature: l => l.mb,
    applyZOrder: () => {},
    map: { fitBounds: () => { seen.fitted++; } },
    download: (name, blob) => { seen.downloads.push({ name, blob }); return Promise.resolve(true); },
    imports: Object.assign(a.MB.imports, { openFiles: (files, opts) => { seen.imports.push({ names: files.map(f => f.name), opts }); return Promise.resolve([]); } }),
    mapSources: { importFiles: files => { seen.maps.push(files.map(f => f.name)); return Promise.resolve({}); } }
  });
  Object.assign(a.MB, extra || {});
  return Object.assign(a, { seen });
}
const pkgFile = (name, entries) => fileOf(name, zipOf([{ name: 'MANIFEST/manifest.xml', data: manifestXml(name.replace(/\.zip$/, '')) }].concat(entries)));
const cotFile = (name, text) => fileOf(name, Buffer.from(text));

test('a data package becomes one layer of objects, in one undo step', async () => {
  const a = app();
  const two = event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='Water'/><color argb='-65536'/>")
    + event({ uid: 's1', type: 'u-d-f' }, links([[1, 2], [3, 4]]) + "<contact callsign='Path'/>");
  const n = await a.C.openFiles([pkgFile('Trial.zip', [{ name: 'x/x.cot', data: two }])]);
  assert.equal(n, 2);
  assert.deepEqual(plain(a.seen.layers.map(l => l.name)), ['Trial'], 'one layer, named after the package');
  assert.deepEqual(plain(a.seen.commits), ['import TAK'], 'and one step to undo');
  assert.equal(a.seen.made.length, 2);
  assert.equal(a.seen.made[0].layerId, 'L1');
  assert.deepEqual(plain(a.seen.made.map(d => d.tak.uid)), ['m1', 's1']);
  assert.equal(a.seen.made[0].name, 'Water');
  assert.equal(a.seen.made[0].style.color, '#ff0000');
  assert.equal(a.seen.fitted, 1, 'and the map goes to it');
  assert.match(a.toasts.join(' '), /Imported 2 objects from “Trial”/);
});

test('a .cot file is read the same way, named after the file', async () => {
  const a = app();
  const n = await a.C.openFiles([cotFile('scouts.cot', event({ uid: 'c1', type: 'a-f-G-U-C' }, "<contact callsign='Scout'/>"))]);
  assert.equal(n, 1);
  assert.deepEqual(plain(a.seen.layers.map(l => l.name)), ['scouts']);
  assert.equal(a.seen.made[0].type, 'marker');
});

test('what the project already has is not imported a second time, and the toast says so', async () => {
  const a = app();
  a.MB.featureLayers.old = { mb: { id: 'old', tak: { uid: 'm1', type: 'b-m-p-s-m' } } };
  a.MB.featureLayers['GG-2'] = { mb: { id: 'GG-2' } };
  const text = event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='Again'/>")
    + event({ uid: 'GenGIS-P1-GG-2', type: 'b-m-p-s-m' }, "<contact callsign='Ours'/>")
    + event({ uid: 'new', type: 'b-m-p-s-m' }, "<contact callsign='New one'/>");
  const n = await a.C.openFiles([cotFile('again.cot', text)]);
  assert.equal(n, 1, 'only the one that is not here yet');
  assert.equal(a.seen.made[0].tak.uid, 'new');
  assert.match(a.toasts.join(' '), /Imported 1 object from \u201cagain\u201d \u00b7 2 already here/, a.toasts.join(' '));
  assert.ok(!/skipped/.test(a.toasts.join(' ')), 'what is already here was not "skipped"');
  // and when that is all there is in it
  const b = app();
  b.MB.featureLayers.old = { mb: { id: 'old', tak: { uid: 'm1', type: 'b-m-p-s-m' } } };
  assert.equal(await b.C.openFiles([cotFile('again.cot', event({ uid: 'm1', type: 'b-m-p-s-m' }, ''))]), 0);
  assert.match(b.toasts.join(' '), /Already in this project: 1 object/);
  assert.deepEqual(plain(b.seen.commits), [], 'and nothing was added to undo');
});

test('the same uid twice in one file: the later event wins', async () => {
  const a = app();
  const early = event({ uid: 'u1', type: 'b-m-p-s-m', time: iso(now - 60000), start: iso(now - 60000) }, "<contact callsign='Then'/>");
  const late = event({ uid: 'u1', type: 'b-m-p-s-m', time: iso(now), start: iso(now) }, "<contact callsign='Now'/>");
  assert.equal(await a.C.openFiles([cotFile('twice.cot', early + late)]), 1);
  assert.equal(a.seen.made[0].name, 'Now');
  const b = app();
  assert.equal(await b.C.openFiles([cotFile('twice.cot', late + early)]), 1, 'whichever way round they are written');
  assert.equal(b.seen.made[0].name, 'Now');
});

test('a connection package is not read, and the app says where it belongs', async () => {
  const a = app();
  const f = pkgFile('server.zip', [{ name: 'config.pref', data: '<preferences/>' }, { name: 'user.p12', data: 'x' }]);
  assert.equal(await a.C.openFiles([f]), 0);
  assert.deepEqual(plain(a.seen.layers), [], 'nothing is imported');
  assert.deepEqual(plain(a.seen.commits), []);
  assert.match(a.toasts.join(' '), /Connection packages work in the GenGIS desktop and Android apps\./);
  const b = app();
  b.MB.native = { tak: {} };
  await b.C.openFiles([pkgFile('server.zip', [{ name: 'user.p12', data: 'x' }])]);
  assert.match(b.toasts.join(' '), /This is a connection package\. Import it under Data, TAK\./);
});

test('a package that holds KML and no event goes to the file-imports reader, and says nothing of its own', async () => {
  const a = app();
  const n = await a.C.openFiles([pkgFile('overlays.zip', [{ name: 'area.kml', data: '<kml/>' }])]);
  assert.equal(n, 0);
  assert.deepEqual(plain(a.seen.imports), [{ names: ['overlays.zip'], opts: { routed: true } }]);
  assert.deepEqual(plain(a.seen.maps), []);
  assert.deepEqual(plain(a.toasts), [], 'no "nothing found" and no "0 objects": the other reader answers');
  assert.deepEqual(plain(a.seen.commits), []);
});

test('a package with both goes both ways, and the KML is not counted as skipped', async () => {
  const a = app();
  const n = await a.C.openFiles([pkgFile('mixed.zip', [
    { name: 'x/x.cot', data: event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='Point'/>") },
    { name: 'area.kml', data: '<kml/>' },
    { name: 'towns.geojson', data: '{}' }
  ])]);
  assert.equal(n, 1);
  assert.deepEqual(plain(a.seen.imports), [{ names: ['mixed.zip'], opts: { routed: true } }]);
  assert.match(a.toasts.join(' '), /Imported 1 object from “mixed”$/, 'nothing was skipped: ' + a.toasts.join(' '));
});

test('a package of map sources goes to the map-source reader', async () => {
  const a = app();
  const n = await a.C.openFiles([pkgFile('sources.zip', [{ name: 'tiles/osm.xml', data: '<customMapSource><name>OSM</name></customMapSource>' }])]);
  assert.equal(n, 0);
  assert.deepEqual(plain(a.seen.maps), [['sources.zip']]);
  assert.deepEqual(plain(a.seen.imports), []);
  assert.deepEqual(plain(a.toasts), []);
});

test('a file that is nothing at all is said to be nothing, once', async () => {
  const a = app();
  assert.equal(await a.C.openFiles([cotFile('empty.cot', 'hello there')]), 0);
  assert.equal(a.toasts.length, 1);
  assert.match(a.toasts[0], /No TAK objects in it/);
  assert.equal(await a.C.openFiles([]), 0, 'and no files at all says nothing');
  assert.equal(a.toasts.length, 1);
});

test('the project goes out as a package, with what cannot go named', async () => {
  const a = app();
  Object.keys(OBJECTS).forEach((k, i) => { a.MB.featureLayers['f' + i] = { mb: Object.assign({ id: 'f' + i }, OBJECTS[k]) }; });
  a.MB.featureLayers.pic = { mb: { id: 'pic', type: 'svg', latlng: [1, 2], svg: { svgId: 's1' }, style: styleOf() } };
  await a.C.exportPackage();
  assert.equal(a.seen.downloads.length, 1);
  assert.equal(a.seen.downloads[0].name, 'My map.zip');
  assert.match(a.toasts.join(' '), /TAK data package exported \(9 objects\) · 1 picture left out/);
  const bytes = new Uint8Array(await a.seen.downloads[0].blob.arrayBuffer());
  const r = await a.C.readPackage(bytes);
  assert.equal(r.events.length, 9, 'and the package reads back as those objects');
  assert.equal(r.name, 'My map');
});

test('an export that the share sheet refuses says nothing', async () => {
  const a = app();
  a.MB.featureLayers.f1 = { mb: Object.assign({ id: 'f1' }, OBJECTS.marker) };
  a.MB.download = () => Promise.resolve(false);
  await a.C.exportPackage();
  assert.deepEqual(plain(a.toasts), []);
});

test('a project with nothing in it says so instead of writing an empty package', async () => {
  const a = app();
  await a.C.exportPackage();
  assert.deepEqual(plain(a.seen.downloads), []);
  assert.match(a.toasts.join(' '), /Nothing to export/);
});

test('a .cot file and a data package picked in File imports go to the TAK reader, and go there once', async () => {
  const a = load();
  const got = [], calls = [];
  a.MB.cot.openFiles = files => { calls.push(files.map(f => f.name)); return a.MB.imports.openFiles(files, { routed: true }); };
  a.MB.emit = () => {};
  a.MB.busy = { set() {}, clear() {} };
  const pkg = pkgFile('mission.zip', [{ name: 'x/x.cot', data: event({ uid: 'm1' }, '') }]);
  const cot = cotFile('one.cot', event({ uid: 'm2' }, ''));
  const kml = fileOf('shapes.kml', '<kml><Document/></kml>');
  await a.MB.imports.openFiles([pkg, cot, kml]);
  assert.deepEqual(plain(calls), [['one.cot', 'mission.zip']], 'both, in one call, and only once (no loop back)');
  assert.ok(a.toasts.join(' ').length >= 0);
  assert.ok(got.length === 0);
});

test('the File imports picker takes .cot and .zip as well', () => {
  const src = read('js/fileimports.js');
  const accept = /el\.accept = '([^']+)'/.exec(src)[1];
  assert.ok(accept.split(',').includes('.cot'), accept);
  assert.ok(accept.split(',').includes('.zip'), accept);
});

/* ---------------------------------------------------------------- the objects themselves
 * js/features.js and js/project.js over a map that is only told things: what an object remembers of TAK, what a
 * saved project writes of it, and what a copy of it does not carry. */
function project() {
  const classList = () => { const s = new Set(); return { add: c => s.add(c), remove: c => s.delete(c), contains: c => s.has(c), toggle: () => {} }; };
  class Evented {
    constructor() { this._ev = {}; }
    on(t, fn) { String(t).split(' ').forEach(x => (this._ev[x] = this._ev[x] || []).push(fn)); return this; }
    off() { return this; }
    once(t, fn) { return this.on(t, fn); }
    fire(t, d) { (this._ev[t] || []).slice().forEach(fn => fn(Object.assign({ type: t, target: this }, d))); return this; }
    getTooltip() { return this._tip || null; }
    bindTooltip(c, o) { this._tip = { content: c, options: o || {}, setContent(x) { this.content = x; } }; return this; }
    unbindTooltip() { this._tip = null; return this; }
    isTooltipOpen() { return false; }
    openTooltip() { return this; }
    closeTooltip() { return this; }
  }
  class Marker extends Evented {
    constructor(ll, o) { super(); this._latlng = ll; this.options = Object.assign({}, o); this._icon = null; }
    getLatLng() { return this._latlng; }
    setLatLng(l) { this._latlng = l; return this; }
    getElement() { return this._icon; }
    setIcon(i) { this.options.icon = i; return this; }
    onAdd() { this._icon = { style: {}, classList: classList(), tabIndex: 0 }; }
    onRemove() { this._icon = null; }
  }
  class Shape extends Evented {
    constructor(ll, o) { super(); this._ll = ll; this.options = Object.assign({}, o); }
    getLatLngs() { return this._ll; }
    setLatLngs(l) { this._ll = l; return this; }
    setStyle(o) { Object.assign(this.options, o); return this; }
    getBounds() { return { isValid: () => true, pad() { return this; } }; }
  }
  class Circle extends Shape {
    getLatLng() { return this._ll; }
    getRadius() { return this.options.radius; }
    setRadius(r) { this.options.radius = r; return this; }
  }
  class Group extends Evented {
    constructor() { super(); this.layers = new Set(); this.options = {}; }
    addTo(m) { m.addLayer(this); return this; }
    onAdd(m) { this.layers.forEach(l => m.addLayer(l)); }
    onRemove(m) { this.layers.forEach(l => m.removeLayer(l)); }
    addLayer(l) { this.layers.add(l); if (this._map) this._map.addLayer(l); return this; }
    removeLayer(l) { this.layers.delete(l); return this; }
    hasLayer(l) { return this.layers.has(l); }
    eachLayer(fn) { this.layers.forEach(fn); return this; }
    getBounds() { return { isValid: () => true, pad() { return this; } }; }
  }
  class TheMap extends Evented {
    constructor() { super(); this._on = new Set(); }
    hasLayer(l) { return this._on.has(l); }
    addLayer(l) { if (this._on.has(l)) return this; this._on.add(l); l._map = this; if (l.onAdd) l.onAdd(this); l.fire('add'); return this; }
    removeLayer(l) { if (!this._on.has(l)) return this; this._on.delete(l); if (l.onRemove) l.onRemove(this); l._map = null; l.fire('remove'); return this; }
    getZoom() { return 12; }
    getSize() { return { x: 800, y: 600 }; }
    getCenter() { return { lat: 1, lng: 2 }; }
    setView() { return this; }
    fitBounds() { return this; }
    getPane() { return { appendChild() {} }; }
    getContainer() { return { classList: classList(), appendChild() {} }; }
  }
  const kit = {
    marker: (ll, o) => new Marker(ll, o), featureGroup: () => new Group(),
    latLng: (a, b) => (b === undefined ? { lat: a.lat, lng: a.lng } : { lat: a, lng: b }),
    latLngBounds: ll => ({ isValid: () => true, getSouthWest: () => ll[0], getNorthEast: () => ll[ll.length - 1], pad() { return this; } }),
    divIcon: o => ({ options: o }), point: (x, y) => ({ x, y }),
    polyline: (ll, o) => new Shape(ll, o), polygon: (ll, o) => new Shape(ll, o),
    rectangle: (b, o) => new Shape([[b.getSouthWest(), b.getNorthEast()]], o), circle: (ll, o) => new Circle(ll, o),
    Path: Shape, ImageOverlay: Object.assign(function () {}, { extend: () => class {}, prototype: { _reset() {}, _animateZoom() {} } }),
    DomUtil: { addClass() {}, removeClass() {} }, DomEvent: { stop() {}, stopPropagation() {}, on() {}, off() {} },
    Marker, Util: { falseFn: () => false }
  };
  const ctx = {
    window: { MB: { kit }, addEventListener() {}, removeEventListener() {} }, console, Math, Date,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, TextDecoder, TextEncoder, Blob, DecompressionStream,
    document: { activeElement: null, hasFocus: () => true, createElement: () => ({ style: {}, classList: classList(), appendChild() {} }), addEventListener() {} }
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/features.js', 'js/project.js', 'js/fileimports.js', 'js/cot.js']) vm.runInContext(read(f), ctx, { filename: f });
  const P = ctx.window.MB;
  const toasts = [];
  Object.assign(P, {
    APP: { name: 'GenGIS', version: 'test' }, settings: { providers: [], dataServices: [], keys: {} },
    saveSettings() {}, getProvider: () => null, dataCatalog: [], autosave() {}, toast: t => toasts.push(t),
    map: new TheMap(), multi: new Set(), ui: {}, data: null, noteAdded: () => false,
    tools: { current: 'select', picks: () => true, set() {}, refreshDraw() {} },
    edit: { busy: () => false, snap: { last: null }, handles: { attach() {}, detach() {}, refresh() {} } },
    scaler: { follow() {}, place() {}, attach() {}, detach() {} }, snap: { show() {}, hide() {} },
    groupOf: () => null, dropFromSelection() {}, clearMulti() {}, selectGroup() {}, toggleMulti() {}
  });
  P.createLayer('Layer 1');
  P.resetHistory();
  return { MB: P, toasts };
}

test('an object remembers which TAK event it is, and a saved project keeps those two fields', () => {
  const { MB: P } = project();
  const f = P.restoreFeature({ type: 'marker', latlng: [10, 20], name: 'From TAK', style: P.deepClone(P.currentStyle), tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  assert.deepEqual(plain(f.mb.tak), { uid: 'ATAK-9', type: 'b-m-p-s-m' });
  assert.deepEqual(plain(P.serializeFeature(f).tak), { uid: 'ATAK-9', type: 'b-m-p-s-m' });
  const saved = P.projectForFile(P.serializeProject());
  assert.deepEqual(plain(saved.features[0].tak), { uid: 'ATAK-9', type: 'b-m-p-s-m' }, 'it survives the saved-fields list');
  const opened = JSON.parse(JSON.stringify(saved));
  P.clearAll();
  P.loadProject(opened);
  const again = Object.values(P.featureLayers)[0];
  assert.deepEqual(plain(again.mb.tak), { uid: 'ATAK-9', type: 'b-m-p-s-m' }, 'and comes back when the project is opened');
});

test('nothing else is kept on an object under tak, whatever a file says', () => {
  const { MB: P } = project();
  const takOf = t => (P.restoreFeature({ type: 'marker', latlng: [1, 2], style: P.deepClone(P.currentStyle), tak: t }).mb.tak);
  assert.deepEqual(plain(takOf({ uid: 'u', type: 't', secret: 'x', sent: true })), { uid: 'u', type: 't' });
  assert.equal(takOf({ uid: 'u' }), undefined, 'a half-filled one is no reference at all');
  assert.equal(takOf({ uid: '', type: 't' }), undefined);
  assert.equal(takOf({ uid: 1, type: 2 }), undefined);
  assert.equal(takOf('ATAK-9'), undefined);
  assert.equal(takOf({ uid: new Array(200).join('u'), type: 't' }), undefined, 'and a uid longer than the limit is not kept');
  assert.equal(takOf({ uid: 'u', type: new Array(100).join('t') }), undefined);
});

test('a copy of an object is not the same TAK event', () => {
  const { MB: P } = project();
  const f = P.restoreFeature({ type: 'marker', latlng: [10, 20], name: 'One', style: P.deepClone(P.currentStyle), tak: { uid: 'ATAK-9', type: 'b-m-p-s-m' } });
  const copy = P.duplicateFeature(f.mb.id);
  assert.equal(copy.mb.tak, undefined, 'Duplicate makes an object of its own');
  assert.equal(f.mb.tak.uid, 'ATAK-9', 'and leaves the original as it was');
  P.duplicateLayer(P.state.layers[0].id);
  P.layerFeatures(P.state.layers[1].id).forEach(c => assert.equal(c.mb.tak, undefined, 'a copied layer carries none either'));
});

test('every kind of imported object is a real object of the project', () => {
  const { MB: P } = project();
  const C2 = P.cot, made = [];
  for (const kind of Object.keys(OBJECTS)) {
    const ev = C2.fromFeature(OBJECTS[kind], { projectId: 'P1', now: Date.now() });
    const it = C2.read(C2.parseOne(C2.toXml(ev)), Date.now()).item;
    const d = C2.toFeature(it, P.deepClone(P.currentStyle));
    const l = P.restoreFeature(Object.assign({ layerId: P.activeLayer().id }, d));
    assert.ok(l, kind + ' reaches the map');
    assert.equal(l.mb.tak.uid, ev.uid, kind + ' knows its event');
    made.push(P.serializeFeature(l).type);
  }
  assert.deepEqual(plain(made), ['marker', 'marker', 'line', 'line', 'line', 'polygon', 'polygon', 'rectangle', 'circle']);
  assert.equal(P.serializeProject().features.length, Object.keys(OBJECTS).length);
});

test('the file-imports reader makes layers of the overlays in a package and leaves its events alone', async () => {
  const kml = '<?xml version="1.0"?><kml><Document><name>Area</name><Placemark><name>Hut</name><Point><coordinates>2,1</coordinates></Point></Placemark></Document></kml>';
  const f = pkgFile('mixed.zip', [
    { name: 'x/x.cot', data: event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='Point'/>") },
    { name: 'area.kml', data: kml }
  ]);
  const r = await MB.imports.read.files([f]);
  assert.deepEqual(plain(r.fail), [], 'the .cot in it is no failure of that reader');
  assert.equal(r.layers.length, 1, 'one layer, from the KML');
  assert.equal(r.layers[0].kind, 'KML');
  assert.equal(r.layers[0].features.length, 1, 'and the event is not a feature of it (no double import)');
});

test('a telestration inside a telestration is not unpacked a second time', () => {
  const esc1 = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;');
  const inner = event({ uid: 'in', type: 'u-d-f-m' }, "<link line='" + esc1(event({ uid: 'deep', type: 'u-d-f' }, links([[5, 6], [7, 8]]))) + "'/>");
  const r = C.read(C.parseOne(event({ uid: 'out', type: 'u-d-f-m' }, "<link line='" + esc1(inner) + "'/>")), now);
  assert.deepEqual(plain(r), { ignored: 'other' }, 'the inner one holds no points of its own, and is not opened further');
});

test('a file of far too many events asks first, imports as many as the limit allows and counts the rest', async () => {
  const a = app();
  const asked = [];
  a.MB.ask = (q) => { asked.push(q); return Promise.resolve(true); };
  const parts = [];
  for (let i = 0; i < 6000; i++) parts.push("<event uid='U" + i + "' type='b-m-p-s-m'><point lat='1' lon='2'/><detail><contact callsign='x'/></detail></event>");
  const t0 = process.hrtime.bigint();
  const n = await a.C.openFiles([cotFile('flood.cot', parts.join(''))]);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(n, 5000, 'as many as copying a file layer into the project allows');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^This file holds 6,000 objects\. Import the first 5,000\?/, asked[0]);
  assert.match(a.toasts.join(' '), / \u00b7 1,000 more left out \(5,000 at a time\)/, 'and the rest are counted: ' + a.toasts.join(' '));
  assert.ok(!/skipped/.test(a.toasts.join(' ')), 'what was left out for the cap is not "skipped"');
  assert.ok(ms < 30000, 'in ' + ms + ' ms');
  assert.equal(a.seen.layers.length, 1, 'all of it in one layer');
  assert.deepEqual(plain(a.seen.commits), ['import TAK'], 'and one step to undo');
  // said no: nothing is imported at all
  const b = app();
  b.MB.ask = () => Promise.resolve(false);
  assert.equal(await b.C.openFiles([cotFile('flood.cot', parts.join(''))]), 0);
  assert.deepEqual(plain(b.seen.layers), []);
  assert.deepEqual(plain(b.seen.commits), []);
});

test('a shapefile in a package goes to the other reader whole, and its parts are not called failures', async () => {
  const a = app();
  await a.C.openFiles([pkgFile('survey.zip', [
    { name: 'plots/plots.shp', data: 'x' }, { name: 'plots/plots.dbf', data: 'x' },
    { name: 'plots/plots.prj', data: 'x' }, { name: 'plots/plots.shx', data: 'x' },
    { name: 'notes.txt', data: 'hello' }
  ])]);
  assert.deepEqual(plain(a.seen.imports), [{ names: ['survey.zip'], opts: { routed: true } }]);
  const r = await a.C.readPackage(await pkgFile('survey.zip', [{ name: 'plots/plots.shp', data: 'x' }, { name: 'plots/plots.prj', data: 'x' }]).arrayBuffer());
  assert.deepEqual(plain(r.geo), ['plots/plots.shp'], 'the .shp is what says so; its .prj is neither geo nor skipped');
  assert.deepEqual(plain(r.skipped), []);
});

test('a circle goes out as an ellipse of equal radii, with the style link beside it', () => {
  const ev = C.fromFeature(Object.assign({}, OBJECTS.circle, { style: styleOf({ color: '#ff8800', fillColor: '#00ff00', fillOpacity: 0.6, weight: 4 }) }), { projectId: 'P1', now });
  const xml = C.toXml(ev);
  assert.match(xml, /<ellipse major="250\.5" minor="250\.5" angle="360"\/>/, 'the radius in meters, twice');
  assert.match(xml, /<link uid="GenGIS-P1-o9\.Style" type="b-x-KmlStyle" relation="p-c">/);
  assert.match(xml, /<LineStyle><color>ff0088ff<\/color><width>4<\/width><\/LineStyle>/, 'KML writes a color the other way round');
  assert.match(xml, /<PolyStyle><color>9900ff00<\/color><\/PolyStyle>/);
  const it = C.read(C.parseOne(xml), now).item; // and what we write is what we read
  assert.equal(it.kind, 'circle');
  assert.equal(it.radius, 250.5);
  assert.equal(it.color, '#ff8800');
});

/* ---------------------------------------------------------------- what the review of 433946a found */

test('uids that come to the same entry name are told apart, and the writer always ends', () => {
  const ev = u => ({ uid: u, type: 'b-m-p-s-m', how: 'h-e', time: now, start: now, stale: now + 1000, lat: 1, lon: 2, detail: [] });
  const long = 'x'.repeat(56);
  const t0 = process.hrtime.bigint();
  const bytes = C.writePackage([ev(long + '-3'), ev(long + ' 3'), ev(long + '/3'), ev('y'), ev('y')], 'Same names');
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 2000, 'it ended, in ' + ms + ' ms');
  const names = MB.imports.read.zip(bytes).names;
  assert.equal(names.length, 6, 'the manifest and five objects');
  assert.equal(new Set(names).size, 6, 'each with a name of its own: ' + names.join(', '));
  names.forEach(n => assert.ok(!n.includes('..') && !n.includes('\\'), n));
});

test('a file of large events is turned into objects as it is read, and does not pile up in memory', async () => {
  const a = app();
  const one = "<event uid='U" + 'N' + "' type='u-d-f'><point lat='1' lon='2'/><detail>" + "<link point='1,2'/>".repeat(300) + "<a/>".repeat(4000) + '</detail></event>';
  const parts = [];
  for (let i = 0; i < 180; i++) parts.push(one.replace('UN', 'U' + i)); // ~4 MB, 180 events of 4,300 nodes each
  const text = parts.join('');
  assert.ok(text.length > 3000000, 'the file is a few megabytes: ' + text.length);
  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  const n = await a.C.openFiles([cotFile('big.cot', text)]);
  if (global.gc) global.gc();
  const heldMB = Math.round((process.memoryUsage().heapUsed - before) / 1048576);
  assert.equal(n, 180);
  // 180 events of 4,300 nodes held together are hundreds of megabytes; one at a time they are not.
  // Those events held together come to some 115 MB (parse of the same text was measured at that); the
  // objects made of them, one event at a time, come to a fraction of it.
  assert.ok(heldMB < 60, 'it holds ' + heldMB + ' MB after the import');
  assert.equal(a.seen.made[0].latlngs[0].length, 299, 'and the objects are all there, points and all');
});

test('a .cot file larger than a few megabytes is not read at all, and is named', async () => {
  const a = app();
  const big = n => ({ name: n, size: 5 * 1048576, text: () => { throw new Error('it was read'); } });
  assert.equal(await a.C.openFiles([big('huge.cot')]), 0);
  assert.deepEqual(plain(a.toasts), ['\u201chuge.cot\u201d is too large (4 MB at most)'], 'said once, with the limit in it');
  // picked with others: the import's own message names it too, so it is not lost behind the result
  const b = app();
  const n = await b.C.openFiles([big('huge.cot'), cotFile('one.cot', event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='One'/>"))]);
  assert.equal(n, 1);
  assert.deepEqual(plain(b.toasts), ['Imported 1 object from \u201cone\u201d \u00b7 \u201chuge.cot\u201d is too large (4 MB at most)'],
    'the layer is named after the file that was read, and the one that was not is named too: ' + b.toasts.join(' '));
  // several of them: how many, rather than every name
  const c = app();
  await c.C.openFiles([big('a.cot'), big('b.cot'), cotFile('one.cot', event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='One'/>"))]);
  assert.match(c.toasts.join(' '), / \u00b7 2 files are too large \(4 MB at most\)$/, c.toasts.join(' '));
});

test('one import builds only so many points, however many the file holds', async () => {
  const a = app();
  // A package of 34 entries, each holding six shapes of 2,000 points: more points than one import may build.
  const shape = i => "<event uid='S" + i + "' type='u-d-f'><point lat='1' lon='2'/><detail>" + "<link point='1,2'/>".repeat(2000) + '</detail></event>';
  const entries = [];
  for (let e = 0; e < 34; e++) {
    const six = [];
    for (let i = 0; i < 6; i++) six.push(shape(e * 6 + i));
    entries.push({ name: 'e' + e + '/e.cot', data: six.join(''), store: true });
  }
  const t0 = process.hrtime.bigint();
  const n = await a.C.openFiles([pkgFile('many.zip', entries)]);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const points = a.seen.made.reduce((s2, d) => s2 + (d.latlngs ? (d.latlngs[0].length || d.latlngs.length) : 1), 0);
  assert.ok(n > 0 && n < 204, 'some of them, not all: ' + n);
  assert.ok(points <= 400000 + 2000, 'at most four hundred thousand points: ' + points);
  assert.match(a.toasts.join(' '), / left out \(too many points for one import\)/, a.toasts.join(' '));
  assert.ok(!/at a time/.test(a.toasts.join(' ')), 'the points are what stopped it, not the count: ' + a.toasts.join(' '));
  assert.ok(ms < 60000, 'in ' + ms + ' ms');
});

test('a shape of more points than CoT carries keeps its shape, thinned evenly, and the export says so', async () => {
  const ring = [];
  for (let i = 0; i < 2500; i++) ring.push([Math.round(Math.sin(i / 2500 * 6.283) * 1e6) / 1e6, Math.round(Math.cos(i / 2500 * 6.283) * 1e6) / 1e6]);
  const lost = {};
  const ev = C.fromFeature({ id: 'p', type: 'polygon', latlngs: [ring], style: styleOf() }, { projectId: 'P1', now, lost });
  assert.equal(lost.simplified, true, 'the export hears that it was thinned');
  const back = C.toFeature(C.read(C.parseOne(C.toXml(ev)), now).item, styleOf());
  assert.equal(back.type, 'polygon', 'and it is still a polygon, not a line cut short');
  const pts = back.latlngs[0];
  assert.ok(pts.length <= C.LIMITS.points && pts.length > 1900, pts.length + ' points');
  assert.deepEqual(plain(pts[0]), ring[0], 'it starts where it started');
  assert.deepEqual(plain(pts[pts.length - 1]), ring[ring.length - 1], 'and ends where it ended');
  // evenly: the thinned ring still runs all the way round, not only over the first part of it
  const lats = pts.map(p => p[0]);
  assert.ok(Math.max(...lats) > 0.99 && Math.min(...lats) < -0.99, 'the whole ring is still there');
  // a polygon with holes, and a line of several parts: counted the same way
  const h = {};
  C.fromFeature({ id: 'h', type: 'polygon', latlngs: [[[0, 0], [9, 0], [9, 9]], [[1, 1], [2, 1], [2, 2]]], style: styleOf() }, { projectId: 'P1', now, lost: h });
  assert.equal(h.simplified, true, 'a hole stays behind');
  const m = {};
  C.fromFeature({ id: 'm', type: 'line', latlngs: [[[0, 0], [9, 0]], [[1, 1], [2, 1]]], style: styleOf() }, { projectId: 'P1', now, lost: m });
  assert.equal(m.simplified, true, 'and so do the other parts of a line');
});

test('the export toast counts what was simplified and what could not go at all', async () => {
  const a = app();
  const ring = [];
  for (let i = 0; i < 2500; i++) ring.push([i / 1000, i / 1000]);
  a.MB.featureLayers.p = { mb: { id: 'p', type: 'polygon', latlngs: [ring], style: styleOf() } };
  a.MB.featureLayers.m = { mb: Object.assign({ id: 'm' }, OBJECTS.marker) };
  a.MB.featureLayers.pic = { mb: { id: 'pic', type: 'svg', latlng: [1, 2], svg: { svgId: 's' }, style: styleOf() } };
  await a.C.exportPackage();
  assert.match(a.toasts.join(' '), /TAK data package exported \(2 objects\) · 1 picture left out · 1 simplified/, a.toasts.join(' '));
});

test('fill: only a shape that can be filled carries one, and an unfilled one stays unfilled', () => {
  const xmlOf = (d) => C.toXml(C.fromFeature(d, { projectId: 'P1', now }));
  assert.ok(!/fillColor/.test(xmlOf(OBJECTS.line)), 'a line carries no fill color');
  assert.ok(!/fillColor/.test(xmlOf(OBJECTS.ink)));
  assert.ok(!/fillColor/.test(xmlOf(OBJECTS['measure-line'])));
  assert.match(xmlOf(OBJECTS.polygon), /<fillColor value="/);
  assert.match(xmlOf(OBJECTS.rectangle), /<fillColor value="/);
  const off = Object.assign({}, OBJECTS.polygon, { style: styleOf({ fill: false }) });
  const value = +/<fillColor value="(-?\d+)"/.exec(xmlOf(off))[1];
  assert.equal(C.color(value).opacity, 0, 'an unfilled shape says so with a fill color of no alpha');
  const back = C.toFeature(C.read(C.parseOne(xmlOf(off)), now).item, styleOf());
  assert.equal(back.style.fill, false, 'and it comes back unfilled');
  const filled = C.toFeature(C.read(C.parseOne(xmlOf(OBJECTS.polygon)), now).item, styleOf());
  assert.equal(filled.style.fill, true);
  assert.equal(filled.style.fillOpacity, 0.25);
});

test('a line that ends where it starts keeps its points and is not filled', () => {
  const closed = { id: 'c', type: 'line', latlngs: [[0, 0], [1, 0], [1, 1], [0, 0]], style: styleOf() };
  const xml = C.toXml(C.fromFeature(closed, { projectId: 'P1', now }));
  assert.equal((xml.match(/<link point=/g) || []).length, 4, 'every point of it goes out');
  const back = C.toFeature(C.read(C.parseOne(xml), now).item, styleOf());
  assert.equal(back.style.fill, false, 'and nothing fills it on the way back');
  assert.deepEqual(plain(back.latlngs), [[[0, 0], [1, 0], [1, 1]]], 'CoT has no other way to say "closed", so it is a ring');
});

test('a marker is always drawn: its color goes out solid, and a clear outline comes back visible', () => {
  const faded = Object.assign({}, OBJECTS.marker, { style: styleOf({ opacity: 0 }) });
  const ev = C.fromFeature(faded, { projectId: 'P1', now });
  assert.equal(C.color(+/argb="(-?\d+)"/.exec(C.toXml(ev))[1]).opacity, 1, 'a dot has no outline to fade');
  const back = C.toFeature(C.read(C.parseOne(C.toXml(ev)), now).item, styleOf());
  assert.equal(back.style.opacity, 1);
  // a shape whose outline is clear and whose fill shows it keeps the clear outline
  const noLine = Object.assign({}, OBJECTS.polygon, { style: styleOf({ opacity: 0, fillOpacity: 0.5 }) });
  const shape = C.toFeature(C.read(C.parseOne(C.toXml(C.fromFeature(noLine, { projectId: 'P1', now }))), now).item, styleOf());
  assert.equal(shape.style.opacity, 0, 'the fill is what shows it');
  assert.equal(shape.style.fillOpacity, 0.5);
  // one with neither is shown by its outline, or it would arrive invisible
  const nothing = Object.assign({}, OBJECTS.polygon, { style: styleOf({ opacity: 0, fill: false }) });
  const seen = C.toFeature(C.read(C.parseOne(C.toXml(C.fromFeature(nothing, { projectId: 'P1', now }))), now).item, styleOf());
  assert.equal(seen.style.opacity, 1, 'nothing would be left to see otherwise');
});

test('a text goes out in the color of its words', () => {
  const t = { id: 't', type: 'text', text: 'Hello', latlng: [1, 2], style: styleOf({ color: '#ff0000', textColor: '#00ff00' }) };
  assert.equal(C.color(+/argb="(-?\d+)"/.exec(C.toXml(C.fromFeature(t, { projectId: 'P1', now })))[1]).color, '#00ff00');
});

test('an object with no name of its own is called what it is', () => {
  const callsign = d => /callsign="([^"]*)"/.exec(C.toXml(C.fromFeature(d, { projectId: 'P1', now })))[1];
  assert.equal(callsign(Object.assign({}, OBJECTS.marker, { name: '' })), 'Marker');
  assert.equal(callsign(Object.assign({}, OBJECTS.line, { name: '' })), 'Line');
  assert.equal(callsign(Object.assign({}, OBJECTS.polygon, { name: '' })), 'Polygon');
  assert.equal(callsign(Object.assign({}, OBJECTS.rectangle, { name: '' })), 'Rectangle');
  assert.equal(callsign(Object.assign({}, OBJECTS.circle, { name: '' })), 'Circle');
  assert.equal(callsign({ id: 't', type: 'text', text: '', latlng: [1, 2], style: styleOf() }), 'Text');
});

test('longitudes outside the world: a marker is wrapped, a shape keeps running and is written wrapped', () => {
  const m = C.fromFeature({ id: 'm', type: 'marker', latlng: [10, 181], style: styleOf() }, { projectId: 'P1', now });
  assert.equal(m.lon, -179, 'a marker two degrees past the antimeridian is one degree the other side of it');
  const ev = C.fromFeature({ id: 'l', type: 'line', latlngs: [[0, 179], [0, 181], [0, 183]], style: styleOf() }, { projectId: 'P1', now });
  const xml = C.toXml(ev);
  assert.match(xml, /point="0,179"/);
  assert.match(xml, /point="0,-179"/, 'written inside the world: ' + xml);
  assert.match(xml, /point="0,-177"/);
  assert.equal(ev.lon, -179, 'and <point> is where the shape really is, not between its two halves');
  const back = C.toFeature(C.read(C.parseOne(xml), now).item, styleOf());
  assert.deepEqual(plain(back.latlngs), [[0, 179], [0, 181], [0, 183]], 'and it comes back as one shape, not drawn across the world');
});

test('a shape that crosses the antimeridian comes in whole, and so does a circle drawn over it', () => {
  const it = item({ type: 'u-d-f', point: { lat: 0, lon: 180 } }, links([[0, 179.5], [1, -179.5], [2, -178]]));
  assert.deepEqual(plain(it.latlngs), [[0, 179.5], [1, 180.5], [2, 182]], 'each point stays beside the one before it');
  const ring = item({ type: 'u-d-c-c', point: { lat: 0, lon: 179.99 } }, "<shape><ellipse major='5000' minor='1000' angle='90'/></shape>").latlngs;
  const lons = ring.map(p => p[1]);
  assert.ok(Math.max(...lons) - Math.min(...lons) < 1, 'the ring stays together: ' + Math.min(...lons) + ' to ' + Math.max(...lons));
});

test('remarks keep their words: one trip folds the fields in, and the next changes nothing', () => {
  const d = { id: 'm', type: 'marker', latlng: [1, 2], name: 'N', style: styleOf(), attrs: { Remarks: 'Checked at dawn', Who: 'Team 2' } };
  const trip = x => C.toFeature(C.read(C.parseOne(C.toXml(C.fromFeature(x, { projectId: 'P1', now }))), now).item, styleOf());
  const once = trip(Object.assign({}, d));
  assert.equal(once.attrs.Remarks, 'Checked at dawn\nWho: Team 2', 'the body first, the other fields under it');
  const twice = trip(Object.assign({ id: 'm' }, once));
  assert.equal(twice.attrs.Remarks, once.attrs.Remarks, 'and it says the same the second time round');
  const thrice = trip(Object.assign({ id: 'm' }, twice));
  assert.equal(thrice.attrs.Remarks, once.attrs.Remarks);
});

test("an object's height goes back into the point it came from", () => {
  const it = item({ type: 'b-m-p-s-m', point: { lat: 1, lon: 2, hae: '250.5' } }, "<contact callsign='High'/>");
  const d = C.toFeature(it, styleOf());
  assert.equal(d.attrs['HAE (m)'], 250.5);
  const ev = C.fromFeature(Object.assign({ id: 'x' }, d), { projectId: 'P1', now });
  assert.equal(ev.hae, 250.5, 'written as a height, not as a line of remarks');
  assert.ok(!/HAE/.test(C.toXml(ev)), 'and not in the remarks at all: ' + C.toXml(ev));
});

test('numbers are read strictly: a value that is not a number is not half of one', () => {
  assert.deepEqual(plain(C.read(one({ type: 'b-m-p-s-m', point: { lat: '12abc', lon: '3' } }, '')), now), { ignored: 'bad' });
  assert.deepEqual(plain(C.read(one({ type: 'b-m-p-s-m', point: { lat: '1', lon: '0x10' } }, '')), now), { ignored: 'bad' });
  assert.deepEqual(plain(C.read(one({ type: 'b-m-p-s-m', point: { lat: ' 1 ', lon: '2.5e1' } }, '')), now).item.lon, 25, 'but a number written as a number is read');
  const it = item({ type: 'u-d-c-c' }, "<shape><ellipse major='1e2' minor='1e2'/></shape>");
  assert.equal(it.radius, 100);
  assert.equal(C.read(one({ type: 'u-d-c-c' }, "<shape><ellipse major='100m' minor='100m'/></shape>"), now).ignored, 'other');
});

test('a radius never reaches further than half the world, in or out', () => {
  assert.equal(item({ type: 'u-d-c-c' }, "<shape><ellipse major='1e308' minor='1e308'/></shape>").radius, 20015086);
  const ev = C.fromFeature({ id: 'c', type: 'circle', latlng: [0, 0], radius: 1e12, style: styleOf() }, { projectId: 'P1', now });
  assert.match(C.toXml(ev), /major="20015086"/);
});

test('a .kmz or a .json in a package is named as left out: no reader of the app takes one from a zip', async () => {
  const r = await C.readPackage(await pkgFile('mixed.zip', [
    { name: 'tour.kmz', data: 'x' }, { name: 'data.json', data: '{}' }, { name: 'plots/plots.prj', data: 'x' }
  ]).arrayBuffer());
  assert.deepEqual(plain(r.geo), []);
  assert.deepEqual(plain(r.skipped.map(x => x.name)).sort(), ['data.json', 'tour.kmz']);
  r.skipped.forEach(x => assert.match(x.why, /inside a package cannot be read/));
});

test('an import goes no closer than the file imports do', async () => {
  const a = app();
  const fits = [];
  a.MB.map = { fitBounds: (b, o) => fits.push(o) };
  await a.C.openFiles([cotFile('one.cot', event({ uid: 'm1', type: 'b-m-p-s-m' }, "<contact callsign='One'/>"))]);
  assert.deepEqual(plain(fits), [{ maxZoom: 18 }], 'one marker must not land at the deepest zoom there is');
});

test('hidden, locked and half-written objects go out as the GeoJSON export takes them', async () => {
  const a = app();
  a.MB.featureLayers.h = { mb: Object.assign({ id: 'h', visible: false }, OBJECTS.marker) };
  a.MB.featureLayers.l = { mb: Object.assign({ id: 'l', locked: true }, OBJECTS.line) };
  a.MB.featureLayers.t = { mb: { id: 't', type: 'text', text: 'Being written', latlng: [1, 2], style: styleOf() } };
  await a.C.exportPackage();
  const r = await a.C.readPackage(new Uint8Array(await a.seen.downloads[0].blob.arrayBuffer()));
  assert.equal(r.events.length, 3, 'all three of them');
  const names = r.events.map(e => C.read(e, now).item.name).sort();
  assert.deepEqual(plain(names), ['Being written', 'Camp', 'Track']);
  // (js/storage.js reads every object of MB.featureLayers the same way, hidden or locked, and a text through
  //  MB.features.textOf, which is what MB.serializeFeature gives us here)
  assert.match(read('js/storage.js'), /MB\.exportGeoJSON = async function \(\) \{\s*const features = \[\];\s*Object\.keys\(MB\.featureLayers\)\.forEach/);
});

test('a byte limit that is not a number leaves the zip reader its own limit', async () => {
  const bytes = zipOf([{ name: 'a.txt', data: 'hello' }]);
  const z = MB.imports.read.zip(bytes);
  assert.equal(new TextDecoder().decode(await z.read('a.txt', NaN)).length, 5, 'it is read, within the zip\'s own bound');
  await assert.rejects(() => z.read('a.txt', 2), /too large/);
});

/* ---------------------------------------------------------------- what the review of 03c62e1 found */

// Every value read() reads, with a long run of something that is not what it expects in it. A pattern that leaves
// the engine a choice over a run of characters costs the square of its length, and a crafted event would hold the
// page (or the live link) for minutes; every one of these must cost its own length.
test('a long run of anything in any value of an event costs its own length, not the square of it', () => {
  // (100,000 characters: an event with one of these in it is still inside LIMITS.event, so it is really read and
  //  not only counted. The two longest are there for the other path: one that is too large to read at all.)
  const runs = ['1'.repeat(100000), ' '.repeat(100000), ','.repeat(100000), '.'.repeat(100000), '-'.repeat(100000),
    'a'.repeat(100000), '"'.repeat(100000), "'".repeat(100000), '1'.repeat(50000) + 'x', '-'.repeat(50000) + '1',
    '9'.repeat(40000) + '.' + '9'.repeat(40000) + 'e', '1'.repeat(240000) + 'x', '.'.repeat(240000)];
  // where a value goes: the point's attributes, the event's own, and every detail a kind of event is read by
  const places = [
    r => event({ point: { lat: r, lon: '2' } }, ''),
    r => event({ point: { lat: '1', lon: r } }, ''),
    r => event({ point: { lat: '1', lon: '2', hae: r, ce: r, le: r } }, ''),
    r => event({ uid: r, type: 'b-m-p-s-m' }, ''),
    r => event({ type: r }, ''),
    r => event({ how: r, type: 'b-m-p-s-m' }, ''),
    r => event({ time: r, start: r, stale: r, type: 'b-m-p-s-m' }, ''),
    r => event({ type: 'a-f-G-U-C' }, "<contact callsign='" + r + "'/>"),
    r => event({ type: 'a-f-G-U-C' }, "<track course='" + r + "' speed='" + r + "'/>"),
    r => event({ type: 'a-f-G-U-C' }, "<__group name='" + r + "' role='" + r + "'/>"),
    r => event({ type: 'b-m-p-s-m' }, '<remarks>' + r + '</remarks>'),
    r => event({ type: 'u-d-f' }, "<strokeColor value='" + r + "'/><fillColor value='" + r + "'/><strokeWeight value='" + r + "'/>" + links([[1, 2], [3, 4]])),
    r => event({ type: 'b-m-p-s-m' }, "<color argb='" + r + "'/><color value='" + r + "'/>"),
    r => event({ type: 'u-d-c-c' }, "<shape><ellipse major='" + r + "' minor='" + r + "' angle='" + r + "'/></shape>"),
    r => event({ type: 'u-d-f' }, "<link point='" + r + "," + r + "'/><link point='1,2'/><link point='3,4'/>"),
    r => event({ type: 'u-d-r' }, "<link point='" + r + "'/>" + links([[1, 2], [1, 3], [2, 3], [2, 2]])),
    r => event({ type: 'b-m-r' }, "<link uid='" + r + "' callsign='" + r + "' point='1,2'/><link point='3,4'/>"),
    r => event({ type: 'u-rb-a' }, "<range value='" + r + "'/><bearing value='" + r + "'/><inclination value='" + r + "'/>"
      + "<rangeUnits value='" + r + "'/><bearingUnits value='" + r + "'/><northRef value='" + r + "'/>"),
    r => event({ type: 'u-d-f-m' }, "<link line='" + r + "'/>"),
    r => event({ type: 't-x-d-d' }, "<link uid='" + r + "'/>")
  ];
  const t0 = process.hrtime.bigint();
  let read = 0;
  for (const r of runs) {
    for (const place of places) {
      const got = C.parse(place(r));
      got.events.forEach(ev => { C.read(ev, now); C.toXml(ev); C.wire(ev, now); read++; });
    }
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(read > 100, 'the events were read: ' + read);
  // A few hundred events of 100 kB each: seconds at worst on a busy machine, not the minutes a pattern that
  // backtracks takes over a run that long.
  assert.ok(ms < 30000, 'it took ' + Math.round(ms) + ' ms');
});

test('a number is a number and nothing else, however long the value is', () => {
  const long = '1'.repeat(100) + '.5';
  assert.equal(C.read(one({ type: 'b-m-p-s-m', point: { lat: long, lon: '2' } }, ''), now).ignored, 'bad', 'longer than any number is not a number');
  assert.equal(item({ type: 'b-m-p-s-m', point: { lat: '1.23456789012345', lon: '-2.5e-3' } }, '').lon, -0.0025, 'and one written any usual way is read');
  assert.equal(item({ type: 'u-d-c-c' }, "<shape><ellipse major='1234567890123456789012345678901234567' minor='1234567890123456789012345678901234567'/></shape>").radius, 20015086);
  assert.equal(C.read(one({ type: 'u-d-c-c' }, "<shape><ellipse major='12345678901234567890123456789012345678901' minor='1'/></shape>"), now).ignored, 'other', '41 characters is not a number');
});

test('entry names in a zip cost their own length, however many dots they hold', async () => {
  const name = ('.a'.repeat(20000) + '.' + 'b'.repeat(20000) + '!');  // 60 kB of dots and letters, no real extension
  const t0 = process.hrtime.bigint();
  const r = await C.readPackage(zipOf([{ name: 'MANIFEST/manifest.xml', data: manifestXml('Dots') }, { name, data: 'x' }]));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.events.length, 0);
  assert.equal(r.skipped.length, 1, 'it is named as left out');
  assert.ok(ms < 3000, 'in ' + ms + ' ms');
  assert.equal(MB.imports.read.zip(C.zip([{ name: 'a.b.c.cot', data: new TextEncoder().encode('x') }])).names[0], 'a.b.c.cot', 'and a name with dots in it still reads as its last one');
});

test('points that come to a whole world apart are not run on: they stay as they were written', () => {
  // A ring around a pole: each step is a long way round, not two sides of one meridian.
  const pole = item({ type: 'u-d-f', point: { lat: 80, lon: 0 } }, links([[0, 170], [10, -70], [0, 50], [0, 170]]));
  assert.deepEqual(plain(pole.latlngs), [[0, 170], [10, -70], [0, 50]], 'as written, closed as a ring');
  assert.equal(pole.kind, 'polygon');
  // and a real crossing still runs on
  const across = item({ type: 'u-d-f', point: { lat: 0, lon: 180 } }, links([[0, 179], [0, -179]]));
  assert.deepEqual(plain(across.latlngs), [[0, 179], [0, 181]]);
});

test('an unfilled shape keeps a fill to switch on', () => {
  const off = Object.assign({}, OBJECTS.polygon, { style: styleOf({ fill: false, fillColor: '#00ff00', fillOpacity: 0.4 }) });
  const back = C.toFeature(C.read(C.parseOne(C.toXml(C.fromFeature(off, { projectId: 'P1', now }))), now).item, styleOf({ fillOpacity: 0.3 }));
  assert.equal(back.style.fill, false);
  assert.equal(back.style.fillColor, '#00ff00', 'the color it was drawn with');
  assert.equal(back.style.fillOpacity, 0.3, 'and an opacity that shows something when the fill is switched on');
});

test('the points of an object a later event replaces are counted back', async () => {
  const a = app();
  const big = (uid, n, t) => "<event uid='" + uid + "' type='u-d-f' time='" + iso(t) + "' start='" + iso(t) + "'><point lat='1' lon='2'/><detail>"
    + "<link point='1,2'/>".repeat(n) + '</detail></event>';
  // the same four shapes written again, each time larger: without counting the replaced ones back, the budget
  // would run out and the later writings would be left out
  const parts = [];
  for (let round = 0; round < 3; round++) for (let i = 0; i < 4; i++) parts.push(big('S' + i, 1000 + round * 300, now + round));
  const n = await a.C.openFiles([cotFile('again.cot', parts.join(''))]);
  assert.equal(n, 4, 'four objects, whichever writing won');
  assert.ok(!/more left out/.test(a.toasts.join(' ')), 'and the budget was not eaten by the ones they replaced: ' + a.toasts.join(' '));
  assert.equal(a.seen.made[0].latlngs[0].length, 1599, 'the last writing of each is the one that is here');
});

test('the export says what it left out: pictures apart from objects over the cap', async () => {
  const a = app();
  for (let i = 0; i < 2100; i++) a.MB.featureLayers['f' + i] = { mb: Object.assign({ id: 'f' + i }, OBJECTS.marker) };
  a.MB.featureLayers.p1 = { mb: { id: 'p1', type: 'svg', latlng: [1, 2], svg: { svgId: 's' }, style: styleOf() } };
  a.MB.featureLayers.p2 = { mb: { id: 'p2', type: 'svg', latlng: [1, 2], svg: { svgId: 's' }, style: styleOf() } };
  await a.C.exportPackage();
  assert.match(a.toasts.join(' '), /exported \(2,000 objects\) · 2 pictures left out · 100 more left out \(2,000 at a time\)/, a.toasts.join(' '));
});
