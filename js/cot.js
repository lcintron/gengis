/* GenGIS - Cursor on Target (CoT): TAK events and data packages, read and written here
 * - the file side of TAK, in every version of the app: .cot files and .zip data packages become objects in a layer,
 *   and the project's objects go out as a data package
 * - pure functions over text and bytes (no map, no network): the live link (js/tak.js) reads and writes its events
 *   through the same mapping
 *
 * Everything that comes in is untrusted: every event is read within fixed limits (LIMITS below), every number is
 * range-checked, every string is cut to length and stripped of the characters XML forbids, and nothing is ever
 * expanded (no entities, no DOCTYPE, no recursion - the readers walk with stacks of their own).
 *
 * API: MB.cot
 *   LIMITS                                what one event, one package and one entry may come to
 *   parse(text) -> { events, skipped }    the <event> elements of a file or a stream batch
 *   parseOne(text) -> Ev | null           one event
 *   read(ev, now)                         { item } | { remove: uid } | { ignored: 'control' | 'chat' | 'other' | 'bad' }
 *   toXml(ev) -> string                   one well-formed <event>
 *   wire(ev, now) -> Wire                 what the native bridge's send takes
 *   fromFeature(d, ctx) -> Ev | null      an object (MB.serializeFeature) as an event
 *   toFeature(item, baseStyle)            an item as an object MB.restoreFeature takes
 *   position(o) -> Ev                     our own position as a contact
 *   deleteEvent(uid, now) -> Ev           "remove this one" (t-x-d-d)
 *   affiliation(type), argb(color, opacity), color(int), teamColor(name)
 *   zip(entries) -> Uint8Array            a stored-only .zip
 *   writePackage(evs, name) / readPackage(buf) / sortPackages(files)
 *                                         readPackage also names the entries another reader takes (geo, maps)
 *   openFiles(files) / exportPackage()    the app's two doors (a layer in, a .zip out)
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // What one event, one package and one entry may come to. The same numbers are used by the live link (js/tak.js) and
  // by the native bridges, so an event that is read here is one that can be sent as well.
  const LIMITS = {
    event: 262144,       // bytes (characters) of one <event>: a larger one is skipped unread
    uid: 128, type: 64, callsign: 96, remarks: 4096,
    points: 2000,        // points of one line or ring
    nodes: 5000,         // elements of one <detail>
    depth: 12,           // elements inside one another in <detail>
    attr: 4096,          // characters of one attribute value we write
    events: 20000,       // <event> elements read from one text (further ones are only counted)
    pkgEntries: 2000, pkgEntry: 262144, pkgTotal: 33554432
  };

  /* ---------- strings, numbers and times ---------- */

  // A field of an object's own, whatever its name ("__proto__" too: plain assignment would set the prototype).
  const put = (o, k, v) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
  // The characters XML 1.0 has no place for (C0 controls but tab, newline and return; DEL; the two non-characters;
  // a lone surrogate, which no encoder can write). Dropped from everything that comes in and everything that goes out.
  const BAD_CHARS = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?:[^\ud800-\udbff]|^)[\udc00-\udfff]/g;
  const clean = s => (s == null ? '' : String(s)).replace(BAD_CHARS, m => (m.length > 1 ? m[0] : ''));
  // A one-line field (uid, type, callsign, team): no line breaks or tabs either. Text that may have lines in it
  // (remarks) keeps them, and is only cut to length.
  const line = (s, max) => clean(s).replace(/[\t\n\r]+/g, ' ').trim().slice(0, max);
  const cut = (s, max) => clean(s).trim().slice(0, max);
  const esc = s => clean(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

  /* A number, read strictly: a value must be a number and nothing else. (parseFloat would read "12abc" as 12 and
   * "0x10" as 0, so a crafted event could put a position somewhere other than where it says.)
   * Two things keep it cheap on a value that is not a number at all: anything longer than a number can be is refused
   * before the pattern sees it, and the pattern says where the decimal point may be instead of leaving the engine to
   * try every way of splitting a run of digits (which costs the square of the run's length on a run that then fails). */
  const NUM_CHARS = 40; // digits enough for any coordinate, height, speed or radius, and the exponent with them
  const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
  const num = v => {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    const s = String(v == null ? '' : v);
    if (s.length > NUM_CHARS + 2) return null; // (+2: the spaces a value may be written with)
    const t = s.trim();
    return t.length <= NUM_CHARS && NUMBER.test(t) && isFinite(+t) ? +t : null;
  };
  const inRange = (v, max) => typeof v === 'number' && isFinite(v) && Math.abs(v) <= max;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round7 = v => Math.round(v * 1e7) / 1e7; // ~1 cm, as a project file keeps a coordinate
  const MAX_RADIUS = 20015086; // meters: half the way around the world, the largest circle there can be
  // '#rrggbb', whatever was given ('#abc', a color name or nothing: white, as a color we can at least write).
  const hex6 = c => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : '#ffffff');
  // hae, ce and le: unknown is written as 9999999 by every TAK client, and anything that large means nothing.
  const UNKNOWN = 9999999;
  const alt = v => { const n = num(v); return n == null || Math.abs(n) >= UNKNOWN ? null : n; };
  // A time attribute (ISO 8601) as milliseconds. A long string is cut first: it is a date or it is nothing.
  const msOf = v => { const t = Date.parse(String(v == null ? '' : v).slice(0, 48)); return isFinite(t) ? t : null; };
  const isoOf = ms => new Date(clamp(isFinite(ms) ? ms : Date.now(), -62135596800000, 253402300799000)).toISOString();

  // An element or attribute name we are willing to write: anything else would make the XML something other than what
  // it says it is.
  const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
  const tagName = n => (NAME.test(String(n)) ? String(n) : '');

  /* ---------- parsing ---------- */

  const parseXml = text => {
    const r = MB.imports && MB.imports.read && MB.imports.read.parseXml;
    if (!r) throw new Error('the XML reader is not loaded');
    return r(text);
  };
  const kid = (n, name) => (n && n.kids ? n.kids.find(k => k.name === name) : undefined);

  // Where each <event> of a text begins and ends. An event nested in another (telestration sends whole events inside
  // one) stays inside the one that holds it: the openings are counted, as the native readers count them on the wire.
  // One pass over the text, whatever it holds.
  const AFTER = c => c === 32 || c === 9 || c === 10 || c === 13 || c === 47 || c === 62; // space, tab, newline, return, '/', '>'
  function eventSpans(text, onSpan) {
    let i = 0, depth = 0, start = -1;
    while (i < text.length) {
      const lt = text.indexOf('<', i);
      if (lt < 0) break;
      i = lt + 1;
      const close = text.charCodeAt(lt + 1) === 47;
      const at = lt + (close ? 2 : 1);
      if (!text.startsWith('event', at) || !AFTER(text.charCodeAt(at + 5))) continue;
      const gt = text.indexOf('>', at + 5);
      const end = gt < 0 ? text.length : gt + 1;
      i = end;
      if (close) {
        if (depth && !--depth) { onSpan(start, end); start = -1; }
        continue;
      }
      if (!depth) start = lt;
      if (gt > 0 && text.charCodeAt(gt - 1) === 47) { // <event .../>: an event with nothing in it
        if (!depth) { onSpan(start, end); start = -1; }
      } else depth++;
    }
    if (depth && start >= 0) onSpan(start, text.length); // (a file cut off: what there is of the last one)
  }

  // A <detail>'s children, copied within the limits: at most LIMITS.nodes elements, at most LIMITS.depth deep, names
  // and text cleaned. Breadth first with a queue of its own, so an event nested 1,000 deep cannot overflow the stack.
  // Attribute values are kept whole (an event's own text is bounded already, and telestration carries whole events in
  // an attribute).
  function pruneDetail(detail) {
    const top = [];
    if (!detail || !detail.kids) return top;
    let left = LIMITS.nodes;
    const q = [{ kids: detail.kids, into: top, depth: 1 }];
    for (let at = 0; at < q.length && left > 0; at++) {
      const f = q[at];
      for (const k of f.kids) {
        if (left-- <= 0) break;
        const attrs = {};
        let n = 0;
        for (const key of Object.keys(k.attrs || {})) { if (n++ >= LIMITS.nodes) break; put(attrs, clean(key).slice(0, 64), clean(own(k.attrs, key))); }
        const node = { name: clean(k.name).slice(0, 64), attrs, kids: [], text: clean(k.text) };
        f.into.push(node);
        if (k.kids && k.kids.length && f.depth < LIMITS.depth) q.push({ kids: k.kids, into: node.kids, depth: f.depth + 1 });
      }
    }
    return top;
  }

  // An <event> element as an Ev. Null when it is not usable at all (no uid, no type).
  function evOf(node) {
    const a = node.attrs || {};
    const uid = line(own(a, 'uid'), LIMITS.uid), type = line(own(a, 'type'), LIMITS.type);
    if (!uid || !type) return null;
    const p = kid(node, 'point') || { attrs: {} };
    const lat = num(own(p.attrs, 'lat')), lon = num(own(p.attrs, 'lon'));
    return {
      uid, type, how: line(own(a, 'how'), 64),
      time: msOf(own(a, 'time')), start: msOf(own(a, 'start')), stale: msOf(own(a, 'stale')),
      lat: inRange(lat, 90) ? lat : null, lon: inRange(lon, 180) ? lon : null,
      hae: alt(own(p.attrs, 'hae')), ce: alt(own(p.attrs, 'ce')), le: alt(own(p.attrs, 'le')),
      detail: pruneDetail(kid(node, 'detail'))
    };
  }

  // One event's text (a stream frame, or an attribute that holds a whole event). Never throws.
  function parseOne(text) {
    if (typeof text !== 'string' || !text || text.length > LIMITS.event) return null;
    let root;
    try { root = parseXml(text); } catch (e) { return null; }
    let node = kid(root, 'event');
    if (!node) for (const k of root.kids) { node = kid(k, 'event'); if (node) break; } // one level under a root of its own
    if (!node) return null;
    try { return evOf(node); } catch (e) { return null; }
  }

  /* Every event of a text, one at a time: `onEvent(ev)` is called with each and may answer false to count it as
   * skipped. Nothing holds on to an event afterwards, so a reader that turns each one into something smaller (an
   * object of the project) keeps only one event's worth of nodes alive, whatever the file holds. Returns how many
   * were skipped. */
  function scan(text, onEvent) {
    let skipped = 0, seen = 0;
    if (typeof text !== 'string' || !text) return 0;
    eventSpans(text, (from, to) => {
      // Too large, or more than one text may hold: counted, and not read at all. A crafted event is never parsed
      // outside its own bound, and a file of a million events costs one pass over its text.
      if (seen++ >= LIMITS.events || to - from > LIMITS.event) { skipped++; return; }
      const ev = parseOne(text.slice(from, to));
      if (!ev || onEvent(ev) === false) skipped++;
    });
    return skipped;
  }

  // Every event of a file or of a batch from the wire, all together. Never throws: what cannot be read is counted.
  // (A whole file's worth of events is a lot of nodes to hold: the import reads them one at a time, with scan.)
  function parse(text) {
    const events = [];
    const skipped = scan(text, ev => { events.push(ev); });
    return { events, skipped };
  }

  /* ---------- colors ---------- */

  const hex2 = n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  // A color and its opacity as the signed 32-bit ARGB integer every TAK client writes.
  function argb(color, opacity) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
    const rgb = m ? parseInt(m[1], 16) : 0xffffff;
    const op = opacity == null || !isFinite(opacity) ? 1 : clamp(+opacity, 0, 1);
    return ((Math.round(op * 255) << 24) | rgb) | 0;
  }
  // The other way: '#rrggbb' and 0..1, from a signed or unsigned 32-bit integer. Null for anything else.
  function color(int) {
    const n = num(int);
    if (n == null || Math.abs(n) > 4294967295) return null;
    const v = (n < 0 ? n + 4294967296 : n) >>> 0;
    const a = (v >>> 24) & 255;
    return { color: '#' + hex2((v >>> 16) & 255) + hex2((v >>> 8) & 255) + hex2(v & 255), opacity: Math.round(a / 255 * 100) / 100 };
  }

  // The 14 team names of a TAK client, as a color for the map. The names are the ones ATAK offers; the colors are
  // GenGIS's reading of them (one hue each, light enough on a dark map).
  const TEAMS = {
    white: '#ffffff', yellow: '#ffff00', orange: '#ff9d00', magenta: '#ff00ff', red: '#ff0000', maroon: '#a10000',
    purple: '#9b30d9', 'dark blue': '#1b3fd0', blue: '#2f80ed', cyan: '#00ffff', teal: '#00a0a0', green: '#00ff00',
    'dark green': '#0a8a2a', brown: '#9c6b3f'
  };
  const teamColor = name => own(TEAMS, String(name || '').trim().toLowerCase()) || null;

  /* ---------- affiliation ---------- */

  // The second field of an "a-" type: who it is. The ones beyond friend, hostile, neutral and unknown are read as
  // the nearest of those four (assumed friend as friend; joker, faker and suspect as hostile; pending and the rest
  // as unknown).
  const AFF = { f: 'f', a: 'f', h: 'h', j: 'h', k: 'h', s: 'h', n: 'n', u: 'u', p: 'u', o: 'u', '.': 'u' };
  function affiliation(type) {
    const m = /^a-([A-Za-z.])(?:-|$)/.exec(String(type || ''));
    if (!m) return null;
    return own(AFF, m[1].toLowerCase()) || 'u';
  }

  /* ---------- reading an event as an item ---------- */

  const R = Math.PI / 180, EARTH = 6378137;
  // A point so many meters away on a bearing (MB.destination's math, without the map kit: this file stays pure).
  function dest(lat, lon, bearing, dist) {
    const la = lat * R, lo = lon * R, br = bearing * R, dr = dist / EARTH;
    const la2 = Math.asin(Math.sin(la) * Math.cos(dr) + Math.cos(la) * Math.sin(dr) * Math.cos(br));
    const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(dr) * Math.cos(la), Math.cos(dr) - Math.sin(la) * Math.sin(la2));
    return [round7(la2 / R), round7(((lo2 / R) + 540) % 360 - 180)];
  }
  /* ---------- the antimeridian ----------
   * A longitude as an event carries it: within 180 of Greenwich. A shape drawn across the antimeridian (a line from
   * 179 to -179) is one whose points, as GenGIS keeps and draws them, run on past 180; each point goes out wrapped
   * back inside, and a shape that comes in is unwrapped again - each point put on the same side as the one before,
   * never more than half a world from it - or it would be drawn right across the map the other way. */
  const wrapLon = lon => ((lon + 540) % 360 + 360) % 360 - 180;
  function unwrap(pts) {
    if (pts.length < 2) return pts;
    const lons = pts.map(p => p[1]);
    let min = lons[0], max = lons[0];
    for (let i = 1; i < lons.length; i++) {
      const d = lons[i] - lons[i - 1];
      if (d > 180 || d < -180) lons[i] = round7(lons[i] - Math.round(d / 360) * 360);
      if (lons[i] < min) min = lons[i];
      if (lons[i] > max) max = lons[i];
    }
    // A whole world across, or more, once it is run on: these points are not two sides of one meridian (a ring
    // around a pole, or points simply far apart), and they stay exactly as they were written.
    if (max - min >= 360) return pts;
    for (let i = 0; i < pts.length; i++) pts[i][1] = lons[i];
    return pts;
  }
  // "lat,lon" or "lat,lon,hae" as [lat, lon], or null.
  function pointPair(s) {
    const parts = String(s == null ? '' : s).split(',');
    if (parts.length < 2) return null;
    const lat = num(parts[0]), lon = num(parts[1]);
    return inRange(lat, 90) && inRange(lon, 360) ? [round7(lat), round7(wrapLon(lon))] : null;
  }
  const same = (a, b) => a && b && Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  // The <link point="..."> list of a shape, in the order it was written, at most LIMITS.points of them, and run on
  // across the antimeridian where it crosses one.
  function linkPoints(detail) {
    const pts = [];
    for (const n of detail) {
      if (n.name !== 'link') continue;
      const p = pointPair(own(n.attrs, 'point'));
      if (p) { pts.push(p); if (pts.length >= LIMITS.points) break; }
    }
    return unwrap(pts);
  }
  // A ring whose first point is repeated at the end is closed: the repeat is dropped and it is a polygon.
  function closedRing(pts) {
    if (pts.length > 3 && same(pts[0], pts[pts.length - 1])) return pts.slice(0, -1);
    return null;
  }
  const findName = (detail, name) => detail.find(n => n.name === name);
  const attrOf = (detail, name, key) => { const n = findName(detail, name); return n ? own(n.attrs, key) : undefined; };
  const textOf = (detail, name) => { const n = findName(detail, name); return n ? n.text : ''; };
  // The uid a t-x-d-d names: the <link uid="..."> of the thing to remove.
  function linkUid(detail) {
    for (const n of detail) if (n.name === 'link') { const u = line(own(n.attrs, 'uid'), LIMITS.uid); if (u) return u; }
    return '';
  }

  // The item every kind starts from: where it is, when it goes stale, how it is drawn.
  function baseItem(ev, now) {
    const stroke = color(attrOf(ev.detail, 'strokeColor', 'value'));
    const fill = color(attrOf(ev.detail, 'fillColor', 'value'));
    const own1 = color(attrOf(ev.detail, 'color', 'argb') != null ? attrOf(ev.detail, 'color', 'argb') : attrOf(ev.detail, 'color', 'value'));
    const w = num(attrOf(ev.detail, 'strokeWeight', 'value'));
    const time = ev.time == null ? now : ev.time;
    const start = ev.start == null ? time : ev.start;
    const stale = ev.stale != null && ev.stale > start ? ev.stale : time + 300000; // 5 minutes when it says nothing usable
    const paint = stroke || own1;
    return {
      uid: ev.uid, type: ev.type, kind: 'marker', aff: affiliation(ev.type), name: '',
      lat: ev.lat, lon: ev.lon, hae: ev.hae,
      course: null, speed: null, team: '', role: '',
      color: paint ? paint.color : null, opacity: paint ? paint.opacity : 1,
      // A fill color with no alpha left says "not filled", and that is kept as it is (toFeature turns the fill off
      // for it). No fill color at all leaves the object the app's own fill: a line never carries one.
      fill: fill ? fill.color : null, fillOpacity: fill ? fill.opacity : 0.25,
      weight: w == null ? null : clamp(Math.round(w), 1, 12),
      latlngs: null, radius: null, remarks: cut(textOf(ev.detail, 'remarks'), LIMITS.remarks), attrs: {},
      time, start, stale
    };
  }
  const named = (item, detail) => { item.name = line(attrOf(detail, 'contact', 'callsign'), LIMITS.callsign); return item; };
  // At most 40 fields, each its own, whatever it is called.
  function addAttr(item, key, value) {
    if (Object.keys(item.attrs).length >= 40) return;
    const k = line(key, 64);
    if (k) put(item.attrs, k, typeof value === 'number' ? value : line(value, LIMITS.attr));
  }

  // An ellipse around a point as a ring of 72 points. major and minor are radii in meters (what ATAK writes:
  // DrawingCircle hands the ring's radius to both), angle the bearing of the major axis.
  function ellipseRing(lat, lon, major, minor, angle) {
    const a = (isFinite(angle) ? angle : 0) * R, ring = [];
    for (let i = 0; i < 72; i++) {
      const t = i / 72 * 2 * Math.PI, u = major * Math.cos(t), v = minor * Math.sin(t);
      const north = u * Math.cos(a) - v * Math.sin(a), east = u * Math.sin(a) + v * Math.cos(a);
      const d = Math.sqrt(north * north + east * east);
      ring.push(d < 0.01 ? [round7(lat), round7(lon)] : dest(lat, lon, Math.atan2(east, north) / R, d));
    }
    return unwrap(ring); // (one around the antimeridian is drawn there, not across the whole world)
  }


  // One event as what it means: an item for the map, a removal, or the reason it was ignored.
  function read(ev, now) {
    if (!ev || typeof ev !== 'object' || !ev.uid) return { ignored: 'bad' };
    const at = isFinite(now) ? now : Date.now();
    const type = String(ev.type || ''), detail = ev.detail || [];
    if (type === 't-x-d-d' || type.startsWith('t-x-d-d-')) {
      const uid = linkUid(detail);
      return uid ? { remove: uid } : { ignored: 'control' };
    }
    if (type.startsWith('t-x-')) return { ignored: 'control' };          // ping, protocol offers, server control
    if (type.startsWith('b-t-f')) return { ignored: 'chat' };            // chat and file transfer
    if (ev.lat == null || ev.lon == null) return { ignored: 'bad' };
    const item = baseItem(ev, at);

    if (/^a-[A-Za-z.](-|$)/.test(type)) { // an atom: somebody or something on the ground, in the air, at sea
      item.kind = 'contact';
      named(item, detail);
      const track = findName(detail, 'track');
      if (track) {
        const c = num(own(track.attrs, 'course')), s = num(own(track.attrs, 'speed'));
        if (c != null) item.course = ((c % 360) + 360) % 360;
        if (s != null && s >= 0 && s < 1e6) item.speed = s;
      }
      const g = findName(detail, '__group');
      if (g) { item.team = line(own(g.attrs, 'name'), 32); item.role = line(own(g.attrs, 'role'), 32); }
      if (!item.color) item.color = teamColor(item.team);
      return { item };
    }

    if (/^b-m-p/.test(type)) { // a marker: spot map, waypoint, point of interest
      item.kind = 'marker';
      named(item, detail);
      return { item };
    }

    if (type === 'u-d-c-c' || type === 'u-r-b-c-c') { // a circle, or an ellipse drawn as one
      const ell = kid(findName(detail, 'shape'), 'ellipse') || findName(detail, 'ellipse');
      const major = ell ? num(own(ell.attrs, 'major')) : null, minor = ell ? num(own(ell.attrs, 'minor')) : null;
      if (major == null || major <= 0) return { ignored: 'other' };
      const a2 = Math.min(major, MAX_RADIUS), b = Math.min(minor == null || minor <= 0 ? a2 : minor, MAX_RADIUS);
      named(item, detail);
      if (Math.abs(a2 - b) < 0.01) { item.kind = 'circle'; item.radius = a2; }
      else { item.kind = 'polygon'; item.latlngs = ellipseRing(ev.lat, ev.lon, a2, b, num(own(ell.attrs, 'angle')) || 0); }
      return { item };
    }

    if (type === 'u-d-r') { // a rectangle: its four corners as they were drawn, turned ones too
      const corners = linkPoints(detail), pts = closedRing(corners) || corners;
      if (pts.length < 3) return { ignored: 'other' };
      item.kind = pts.length === 4 ? 'rectangle' : 'polygon';
      item.latlngs = pts;
      named(item, detail);
      return { item };
    }

    if (type === 'u-d-f-m') { // telestration: whole events inside the link attributes, one level down only
      const parts = [];
      let n = 0;
      for (const l of detail) {
        if (l.name !== 'link' || parts.length >= 20) continue;
        const inner = parseOne(String(own(l.attrs, 'line') || ''));
        if (!inner) continue;
        const pts = linkPoints(inner.detail || []).slice(0, Math.max(0, LIMITS.points - n));
        if (pts.length > 1) { parts.push(pts); n += pts.length; }
      }
      if (!parts.length) return { ignored: 'other' };
      item.kind = 'line';
      item.latlngs = parts.length === 1 ? parts[0] : parts;
      named(item, detail);
      return { item };
    }

    if (type === 'u-rb-a') { // range and bearing: one leg from the point
      const rng = num(attrOf(detail, 'range', 'value')), brg = num(attrOf(detail, 'bearing', 'value'));
      if (rng == null || brg == null || rng <= 0) return { ignored: 'other' };
      // The value is in meters and the bearing in degrees from true north, whatever <rangeUnits>, <bearingUnits> and
      // <northRef> say: those three carry the user's display preference, not the units of the numbers (ATAK writes
      // the range as a distance in meters and the bearing as a bearing, and the three from its own settings).
      const meters = Math.min(rng, MAX_RADIUS); // (half the way around: anything further is not a line on the map)
      const bearing = ((brg % 360) + 360) % 360;
      item.kind = 'line';
      item.latlngs = unwrap([[round7(ev.lat), round7(ev.lon)], dest(ev.lat, ev.lon, bearing, meters)]);
      named(item, detail);
      addAttr(item, 'Range (m)', Math.round(meters));
      addAttr(item, 'Bearing (true)', Math.round(bearing * 10) / 10);
      return { item };
    }

    if (type === 'b-m-r') { // a route: its legs, and the names of its checkpoints
      const pts = [];
      let cp = 0;
      for (const l of detail) {
        if (l.name !== 'link' || pts.length >= LIMITS.points) continue;
        const p = pointPair(own(l.attrs, 'point'));
        if (!p) continue;
        pts.push(p);
        const cs = line(own(l.attrs, 'callsign'), 64);
        if (cs) addAttr(item, 'Checkpoint ' + (++cp), cs);
      }
      if (pts.length < 2) return { ignored: 'other' };
      item.kind = 'line';
      item.latlngs = unwrap(pts);
      named(item, detail);
      return { item };
    }

    if (/^u-d-/.test(type)) { // free-form drawings: a line, or a polygon when the ring is closed
      const all = linkPoints(detail), ring = closedRing(all);
      if ((ring || all).length < 2) return { ignored: 'other' };
      item.kind = ring ? 'polygon' : 'line';
      item.latlngs = ring || all;
      named(item, detail);
      return { item };
    }

    return { ignored: 'other' };
  }

  /* ---------- writing an event ---------- */

  // A <detail>'s children as text. Walks with a stack of its own; an element or attribute whose name is not a name
  // is left out, so nothing in an event can turn into markup of its own.
  function detailXml(nodes) {
    let out = '';
    const stack = [];
    for (let i = (nodes || []).length - 1; i >= 0; i--) stack.push(nodes[i]);
    while (stack.length) {
      const n = stack.pop();
      if (typeof n === 'string') { out += n; continue; }
      const name = tagName(n && n.name);
      if (!name) continue;
      let attrs = '';
      for (const k of Object.keys(n.attrs || {})) {
        const an = tagName(k);
        if (an) attrs += ' ' + an + '="' + esc(own(n.attrs, k)) + '"';
      }
      const text = esc(n.text || ''), kids = n.kids || [];
      if (!kids.length && !text) { out += '<' + name + attrs + '/>'; continue; }
      out += '<' + name + attrs + '>' + text;
      stack.push('</' + name + '>');
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  // A number as an event carries it; anything that is not one at all is "unknown", never NaN in the text.
  const n6 = v => (v == null || !isFinite(v) ? UNKNOWN : Math.round(v * 1e6) / 1e6);
  // One event as the text a TAK client reads.
  function toXml(ev) {
    const time = ev.time == null ? Date.now() : ev.time;
    const start = ev.start == null ? time : ev.start;
    const stale = ev.stale == null ? time + 300000 : ev.stale;
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<event version="2.0" uid="' + esc(line(ev.uid, LIMITS.uid)) + '" type="' + esc(line(ev.type, LIMITS.type)) + '"'
      + ' time="' + isoOf(time) + '" start="' + isoOf(start) + '" stale="' + isoOf(stale) + '"'
      + ' how="' + esc(line(ev.how || 'h-e', 64)) + '">\n'
      + '  <point lat="' + n6(inRange(ev.lat, 90) ? ev.lat : 0) + '" lon="' + n6(inRange(ev.lon, 180) ? ev.lon : 0) + '"'
      + ' hae="' + n6(ev.hae) + '" ce="' + n6(ev.ce) + '" le="' + n6(ev.le) + '"/>\n'
      + '  <detail>' + detailXml(ev.detail) + '</detail>\n'
      + '</event>\n';
  }

  // What the native bridge's send takes: the same event, with the stale time as seconds from now (native stamps the
  // times itself, so a clock that is off by a day cannot make an event that is stale on arrival).
  function wire(ev, now) {
    const at = isFinite(now) ? now : Date.now();
    const stale = ev.stale == null ? at + 300000 : ev.stale;
    return {
      uid: line(ev.uid, LIMITS.uid), type: line(ev.type, LIMITS.type), how: line(ev.how || 'h-e', 64),
      staleS: clamp(Math.round((stale - at) / 1000), 5, 2592000),
      lat: inRange(ev.lat, 90) ? ev.lat : 0, lon: inRange(ev.lon, 180) ? ev.lon : 0,
      // (a height that is not a number at all is unknown, never NaN on the wire)
      hae: inRange(ev.hae, UNKNOWN) ? ev.hae : null, ce: inRange(ev.ce, UNKNOWN) ? ev.ce : null, le: inRange(ev.le, UNKNOWN) ? ev.le : null,
      detail: ev.detail || []
    };
  }

  const el = (name, attrs, kids, text) => ({ name, attrs: attrs || {}, kids: kids || [], text: text || '' });
  // One point of a shape: its longitude back inside the world, whatever side of the antimeridian the shape runs on.
  const pointNode = p => el('link', { point: round7(p[0]) + ',' + round7(wrapLon(p[1])) });

  // "Remove this one, everywhere": the event every TAK client reads as a delete.
  function deleteEvent(uid, now) {
    const at = isFinite(now) ? now : Date.now();
    return {
      uid: 'GenGIS-del-' + line(uid, LIMITS.uid - 12), type: 't-x-d-d', how: 'h-g-i-g-o',
      time: at, start: at, stale: at + 60000, lat: 0, lon: 0, hae: null, ce: null, le: null,
      detail: [el('link', { uid: line(uid, LIMITS.uid), relation: 'none', type: 'none' }), el('_forcedelete', {})]
    };
  }

  // Our own position as a contact, as the live link sends it.
  function position(o) {
    const at = isFinite(o.now) ? o.now : Date.now();
    const staleS = clamp(Math.round(num(o.staleS) || 60), 5, 2592000);
    const detail = [el('contact', { callsign: line(o.callsign, LIMITS.callsign) || 'GenGIS' })];
    detail.push(el('__group', { name: line(o.team, 32) || 'Cyan', role: line(o.role, 32) || 'Team Member' }));
    detail.push(el('takv', { device: 'GenGIS', os: 'web', platform: 'GenGIS', version: line(o.version, 32) || '0' }));
    const course = num(o.course), speed = num(o.speed);
    if (course != null || speed != null) {
      detail.push(el('track', {
        course: String(course == null ? UNKNOWN : Math.round((((course % 360) + 360) % 360) * 10) / 10),
        speed: String(speed == null || speed < 0 ? UNKNOWN : Math.round(speed * 100) / 100)
      }));
    }
    const remarks = line(o.remarks, LIMITS.remarks);
    if (remarks) detail.push(el('remarks', {}, [], remarks));
    return {
      uid: line(o.uid, LIMITS.uid) || 'GenGIS', type: line(o.type, LIMITS.type) || 'a-f-G-U-C',
      how: line(o.how, 64) || 'm-g', time: at, start: at, stale: at + staleS * 1000,
      lat: inRange(num(o.lat), 90) ? num(o.lat) : 0, lon: inRange(num(o.lon), 180) ? num(o.lon) : 0,
      hae: null, ce: num(o.ce), le: null, detail
    };
  }

  /* ---------- an object of the project as an event ---------- */

  // The type each kind of object goes out as. A spot marker is what every TAK client draws as a colored dot.
  const OUT_TYPE = {
    marker: 'b-m-p-s-m', text: 'b-m-p-s-m', line: 'u-d-f', ink: 'u-d-f', 'measure-line': 'u-d-f',
    polygon: 'u-d-f', 'measure-area': 'u-d-f', rectangle: 'u-d-r', circle: 'u-d-c-c'
  };
  const CLOSED = { polygon: true, 'measure-area': true };                                  // its ring is written closed
  const FILLS = { polygon: true, 'measure-area': true, rectangle: true, circle: true };    // its inside can be filled
  // What an object with no name of its own is called on the other device: what it is. (The app's own names for the
  // kinds, and the same words here for a reader loaded without them.)
  const KIND_NAME = {
    marker: 'Marker', text: 'Text', line: 'Line', polygon: 'Polygon', rectangle: 'Rectangle', circle: 'Circle',
    ink: 'Annotation', 'measure-line': 'Distance measurement', 'measure-area': 'Area measurement'
  };
  const kindName = t => own(MB.typeLabels || {}, t) || own(KIND_NAME, t) || 'Object';
  // The types a link lets out (electron/tak.js TYPE_OK and TakPlugin.java, the same list): a type kept from an event
  // has to be one of them, or the send would come back refused instead of going out as the type for its kind.
  const SENDABLE = [/^a-[a-z.]-[A-Za-z0-9-]{1,60}$/, /^b-m-[pr](-[A-Za-z0-9]+){0,5}$/, /^u-d-[a-z]+(-[a-z]+){0,2}$/, /^u-rb-a$/];
  // An object that came from TAK keeps the type it came with, as long as it still says what the object is.
  function keepsType(kind, t) {
    if (!t || !SENDABLE.some(re => re.test(t))) return false;
    if (kind === 'marker' || kind === 'text') return /^a-[A-Za-z.](-|$)/.test(t) || /^b-m-p/.test(t);
    if (kind === 'rectangle') return t === 'u-d-r';
    if (kind === 'circle') return t === 'u-d-c-c';
    return t === 'u-d-f'; // line, ink, polygon and the measurements
  }
  /* The first part of a stored geometry as a flat list of [lat, lon]: a polygon's outer ring, a line's first part.
   * A CoT shape is one ring or one line, so a polygon's holes and the other parts of a multi-part line stay behind,
   * and more points than LIMITS.points are thinned evenly (every so many, with the last one kept) rather than cut
   * off at the end, which would leave half a shape. `lost` is told what was left behind, so the export can say so.
   * Longitudes are kept as they are, past 180 too: the points of a shape drawn across the antimeridian run on, and
   * they are wrapped one by one as they are written. */
  function firstPart(ll, max, lost) {
    let at = ll;
    for (let i = 0; i < 8 && Array.isArray(at) && Array.isArray(at[0]) && Array.isArray(at[0][0]); i++) {
      if (at.length > 1 && lost) lost.simplified = true; // holes, or the other parts of a line
      at = at[0];
    }
    if (!Array.isArray(at)) return [];
    const good = [];
    for (const p of (at || [])) {
      const la = num(p && p[0]), lo = num(p && p[1]);
      if (!inRange(la, 90) || !inRange(lo, 36000)) continue;
      good.push([round7(la), round7(lo)]);
    }
    if (good.length <= max) return good;
    if (lost) lost.simplified = true;
    const out = [], k = good.length / max;
    for (let i = 0; i < max - 1; i++) out.push(good[Math.floor(i * k)]);
    out.push(good[good.length - 1]);
    return out;
  }
  // The middle of a shape, worked out where its points really are (past 180 for one across the antimeridian) and
  // wrapped back into the world at the end, so <point> says where the shape is and not where the halves average out.
  const middle = pts => {
    let s = pts[0][0], n = s, w = pts[0][1], e = w;
    pts.forEach(p => { if (p[0] < s) s = p[0]; if (p[0] > n) n = p[0]; if (p[1] < w) w = p[1]; if (p[1] > e) e = p[1]; });
    return [round7((s + n) / 2), round7(wrapLon((w + e) / 2))];
  };
  // Fields the remarks body does not repeat: the body itself, and the height, which goes in the point.
  const OWN_ATTR = { Remarks: true, 'HAE (m)': true };
  /* An object's words as the remarks a TAK client shows: its Remarks field as it stands, then its other fields as
   * "key: value" lines under it. Reading puts the whole body back into Remarks, so the second trip writes the same
   * text again: the round trip settles after one pass instead of folding the fields in once per trip. */
  function remarksOf(d) {
    const a = d.attrs || {}, lines = [];
    const body = own(a, 'Remarks');
    for (const k of Object.keys(a)) {
      if (own(OWN_ATTR, k)) continue;
      const v = own(a, k);
      if (v == null || v === '' || typeof v === 'object') continue;
      lines.push(line(k, 64) + ': ' + line(v, 256));
      if (lines.length >= 40) break;
    }
    const text = body == null || typeof body === 'object' ? '' : String(body);
    return cut([text, lines.join('\n')].filter(Boolean).join('\n'), LIMITS.remarks);
  }

  // An object of the project (MB.serializeFeature) as an event. Null for what TAK has no shape for. `ctx.lost`, when
  // given, hears which objects left something behind (ctx.lost.simplified).
  function fromFeature(d, ctx) {
    if (!d || !d.type || !OUT_TYPE[d.type]) return null; // pictures and SVG placements are not sent (said in the app)
    const c = ctx || {};
    const at = isFinite(c.now) ? c.now : Date.now();
    const style = d.style || {};
    const marker = d.type === 'marker' || d.type === 'text';
    const came = line(d.tak && d.tak.type, LIMITS.type);
    const type = keepsType(d.type, came) ? came : OUT_TYPE[d.type];
    // An object copied from somebody's device keeps the type it had, but goes out under our own uid: sending it
    // under theirs would overwrite the real contact on every device that has it. Markers and shapes keep theirs.
    // What it came as decides that, not what it goes out as: a position is somebody's wherever we send it.
    const kept = line(d.tak && d.tak.uid, LIMITS.uid);
    const uid = kept && !/^a-/i.test(came) ? kept : ('GenGIS-' + line(c.projectId, 48) + '-' + line(d.id, 48));
    const name = line(d.type === 'text' ? d.text : d.name, LIMITS.callsign) || kindName(d.type);
    // A marker is drawn as a dot in its color, and a dot has no outline to fade: its color always goes out solid.
    // A text's color is the color of its words.
    const stroke = marker ? argb(d.type === 'text' ? (style.textColor || style.color) : style.color, 1) : argb(style.color, style.opacity);
    const lost = c.lost || null, detail = [];
    let lat, lon, radius = null;
    const pts = marker ? [] : firstPart(d.latlngs, CLOSED[d.type] ? LIMITS.points - 1 : LIMITS.points, lost);

    if (marker || d.type === 'circle') {
      const p = Array.isArray(d.latlng) ? d.latlng : [];
      if (!inRange(num(p[0]), 90) || !inRange(num(p[1]), 36000)) return null;
      lat = round7(+p[0]); lon = round7(wrapLon(+p[1]));
      if (d.type === 'circle') { radius = num(d.radius); if (radius == null || radius <= 0) return null; radius = Math.min(radius, MAX_RADIUS); }
    } else {
      if (pts.length < 2) return null;
      // A shape whose points jump the antimeridian (one side 179, the other -179) is one shape, not one that runs
      // round the world: its middle is worked out as it lies, and <point> says where that is.
      const m = middle(unwrap(pts.map(q => q.slice())));
      lat = m[0]; lon = m[1];
    }

    if (marker) {
      detail.push(el('color', { argb: String(stroke) }));
      // The icon set a spot marker is drawn from: its path carries the same color (what ATAK writes for one).
      if (type === 'b-m-p-s-m') detail.push(el('usericon', { iconsetpath: 'COT_MAPPING_SPOTMAP/b-m-p-s-m/' + stroke }));
    } else if (d.type === 'circle') {
      // A circle is an ellipse whose radii are the same, in meters, with the style link the public circle schema
      // puts beside it (a TAK client reads the ring's look from there, in KML's aabbggrr order).
      const weight = clamp(num(style.weight) || 3, 1, 12);
      const kml = (col, op) => hex2(clamp(op == null ? 1 : +op, 0, 1) * 255) + hex6(col).slice(1).replace(/^(..)(..)(..)$/, '$3$2$1');
      detail.push(el('shape', {}, [
        el('ellipse', { major: String(round7(radius)), minor: String(round7(radius)), angle: '360' }),
        el('link', { uid: uid + '.Style', type: 'b-x-KmlStyle', relation: 'p-c' }, [
          el('Style', {}, [
            el('LineStyle', {}, [el('color', {}, [], kml(style.color, style.opacity)), el('width', {}, [], String(weight))]),
            el('PolyStyle', {}, [el('color', {}, [], kml(style.fillColor || style.color, style.fill === false ? 0 : style.fillOpacity))])
          ])
        ])
      ]));
    } else {
      const ring = CLOSED[d.type] && pts.length > 2 && !same(pts[0], pts[pts.length - 1]) ? pts.concat([pts[0]]) : pts;
      // (a rectangle goes out as its four corners, turned ones as they are drawn; nothing is closed there)
      (d.type === 'rectangle' ? (closedRing(pts) || pts).slice(0, 4) : ring).forEach(p => detail.push(pointNode(p)));
    }
    if (!marker) {
      detail.push(el('strokeColor', { value: String(stroke) }));
      detail.push(el('strokeWeight', { value: String(clamp(num(style.weight) || 3, 1, 12)) }));
      // Only a shape whose inside can be filled carries a fill color, and an unfilled one carries it with no alpha
      // left: a line with a fill color would come back as a filled shape, and no color at all would be filled with
      // whatever the other end fills with.
      if (FILLS[d.type]) detail.push(el('fillColor', { value: String(argb(style.fillColor || style.color, style.fill === false ? 0 : style.fillOpacity)) }));
    }
    detail.push(el('contact', { callsign: name }));
    const remarks = remarksOf(d);
    if (remarks) detail.push(el('remarks', {}, [], remarks));
    detail.push(el('archive', {})); // (it is kept on the device that receives it, not only while it is fresh)

    return {
      uid, type, how: 'h-g-i-g-o', time: at, start: at,
      stale: at + (marker ? 7 * 86400000 : 86400000), // markers a week, shapes a day, as TAK clients do
      // A height GenGIS knows only as a field goes back where it belongs (it came from a point of somebody else's).
      lat, lon, hae: alt(own(d.attrs || {}, 'HAE (m)')), ce: null, le: null, detail
    };
  }

  /* ---------- an item as an object of the project ---------- */

  const AS_FEATURE = { contact: 'marker', marker: 'marker', line: 'line', polygon: 'polygon', rectangle: 'rectangle', circle: 'circle' };
  const badKey = k => (MB.attrs ? MB.attrs.badKey(k) : (!k || k.length > 64 || k in Object.prototype ? 'no' : ''));

  // An item as the object MB.restoreFeature takes (no id and no layerId: the caller places it). It remembers which
  // TAK event it is, so sending it again goes to the same one.
  function toFeature(item, baseStyle) {
    const type = own(AS_FEATURE, item && item.kind);
    if (!type) return null;
    const style = Object.assign({}, baseStyle || MB.currentStyle || MB.defaultStyle || {});
    const filled = !!(item.fill && item.fillOpacity > 0);
    // An unfilled shape keeps the fill color it was drawn with, and the app's own fill opacity: switching its fill
    // back on in Properties then shows something, which an opacity of 0 would not.
    if (item.fill) { style.fillColor = item.fill; if (filled) style.fillOpacity = item.fillOpacity; }
    // Nothing in the event says the shape is filled: it is not. (A line never carries a fill color, and a shape
    // that came from GenGIS and was drawn unfilled carries one with no alpha left.)
    if (type === 'polygon' || type === 'rectangle' || type === 'circle') style.fill = filled;
    if (item.color) {
      style.color = item.color;
      // A marker is a dot, and a dot with no alpha left is no dot at all: its color is always shown. An outline
      // drawn clear is kept clear only while the fill is what shows the shape, or it would arrive invisible.
      style.opacity = type === 'marker' || (!(item.opacity > 0) && !filled) ? 1 : item.opacity;
    }
    if (item.weight) style.weight = item.weight;
    const d = { type, name: line(item.name, LIMITS.callsign), style, tak: { uid: item.uid, type: item.type } };
    const attrs = {};
    if (item.remarks && !badKey('Remarks')) put(attrs, 'Remarks', item.remarks);
    if (item.hae != null && !badKey('HAE (m)')) put(attrs, 'HAE (m)', Math.round(item.hae * 10) / 10);
    for (const k of Object.keys(item.attrs || {})) { if (!badKey(k)) put(attrs, k, own(item.attrs, k)); }
    if (Object.keys(attrs).length) d.attrs = attrs;
    if (type === 'marker') d.latlng = [round7(item.lat), round7(item.lon)];
    else if (type === 'circle') { d.latlng = [round7(item.lat), round7(item.lon)]; d.radius = item.radius; }
    else if (type === 'polygon' || type === 'rectangle') d.latlngs = [item.latlngs];
    else d.latlngs = item.latlngs;
    return d;
  }

  /* ---------- .zip, written here ----------
   * A data package is a plain zip of text: a manifest and one .cot per object. Nothing is compressed (stored only),
   * so this is a few dozen lines and no library.
   */
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c; }
    return t;
  })();
  function crc32(u8) {
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }
  const utf8 = s => new TextEncoder().encode(String(s));

  // entries: [{ name, data: Uint8Array }] as one zip. Names are UTF-8 (flag bit 11) and every entry carries the same
  // fixed time (1980-01-01), so nothing of when or where it was written is in the file.
  function zip(entries) {
    const locals = [], central = [];
    let off = 0;
    for (const e of (entries || [])) {
      const name = utf8(e.name), data = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data || 0);
      const crc = crc32(data);
      const lh = new Uint8Array(30), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      locals.push(lh, name, data);
      const ch = new Uint8Array(46), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, off, true);
      central.push(ch, name);
      off += 30 + name.length + data.length;
    }
    const cdLen = central.reduce((n, p) => n + p.length, 0);
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    const count = Math.min(locals.length / 3, 65535); // (a zip says how many entries it holds in 16 bits)
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, count, true); ev.setUint16(10, count, true);
    ev.setUint32(12, cdLen, true); ev.setUint32(16, off, true);
    const all = locals.concat(central, [end]);
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    all.forEach(p => { out.set(p, at); at += p.length; });
    return out;
  }

  // A name a zip entry and a folder may carry: letters, digits and a few marks, nothing that could walk out of the
  // package ('/', '\', '..') and nothing a file system refuses.
  const safeName = s => line(s, 64).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 64);

  // The events as a TAK data package: MANIFEST/manifest.xml and one <uid>/<uid>.cot each.
  function writePackage(evs, name) {
    const list = Array.from(evs || []).slice(0, LIMITS.pkgEntries);
    const pkgName = line(name, 64) || 'GenGIS';
    const pkgUid = 'GenGIS-' + (MB.uid ? MB.uid() : Date.now().toString(36));
    const used = new Set(), entries = [], contents = [];
    list.forEach((ev, i) => {
      // One folder per object, named after its uid. Two uids that come to the same name (the characters a file name
      // cannot carry are all written '-') are told apart by a counter of their own: each turn gives a name nobody has
      // had yet, so this ends after at most as many turns as there are entries.
      const want = safeName(ev.uid) || ('object-' + (i + 1));
      let base = want;
      for (let n = 2; used.has(base.toLowerCase()); n++) base = want.slice(0, 48) + '-' + n;
      used.add(base.toLowerCase());
      const path = base + '/' + base + '.cot';
      entries.push({ name: path, data: utf8(toXml(ev)) });
      contents.push('    <Content ignore="false" zipEntry="' + esc(path) + '">\n'
        + '      <Parameter name="uid" value="' + esc(line(ev.uid, LIMITS.uid)) + '"/>\n'
        + '    </Content>');
    });
    const manifest = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<MissionPackageManifest version="2">\n'
      + '  <Configuration>\n'
      + '    <Parameter name="uid" value="' + esc(pkgUid) + '"/>\n'
      + '    <Parameter name="name" value="' + esc(pkgName) + '"/>\n'
      + '    <Parameter name="onReceiveImport" value="true"/>\n'
      + '    <Parameter name="onReceiveDelete" value="false"/>\n'
      + '  </Configuration>\n'
      + '  <Contents>\n' + contents.join('\n') + (contents.length ? '\n' : '') + '  </Contents>\n'
      + '</MissionPackageManifest>\n';
    return zip([{ name: 'MANIFEST/manifest.xml', data: utf8(manifest) }].concat(entries));
  }

  /* ---------- reading a package ---------- */

  const isManifest = n => /^manifest\/manifest\.xml$/i.test(n);
  // A connection package: it holds a TAK server's certificates and the password to them. Nothing in it is read here
  // (the desktop and Android apps read one in native code, where the secrets stay).
  const isConnection = n => /(^|\/)config\.pref$/i.test(n) || /\.p12$/i.test(n);
  const GEO_ENTRY = /\.(kml|geojson|shp)$/i;             // what the file-imports reader makes a layer of, inside a zip
  // A shapefile's companions: no event, and no failure of ours either (that reader takes them with the .shp beside
  // them). A .kmz or a .json in a package is named as left out instead: no reader of the app takes one out of a zip.
  const GEO_PART = /\.(dbf|prj|cpg|shx)$/i;
  // An entry's kind by its name. The last dot is found by hand and only what follows it is matched, so a crafted
  // name of 65,000 dots and letters costs its own length and not the square of it.
  function extOf(n) {
    const name = String(n == null ? '' : n), at = name.lastIndexOf('.');
    const ext = at < 0 ? '' : name.slice(at + 1);
    return ext.length <= 16 && /^[A-Za-z0-9]+$/.test(ext) ? ext.toLowerCase() : '';
  }

  /* A data package: its name, its events, what was left out and why. `geo` and `maps` are the entries another reader
   * of the app takes (KML, GeoJSON and shapefiles; map sources): they are not events and they are not failures.
   * A connection package is recognized by its entry names alone and not one byte of it is read.
   * With `onEvent` given, each event is handed over as it is read and `events` stays empty: an import turns each one
   * into an object of the project there and then, so a 32 MB package never holds 32 MB of events as well. */
  async function readPackage(buf, onEvent) {
    const out = { name: '', events: [], skipped: [], connection: false, geo: [], maps: [] };
    // What was left out is named, but only the first few hundred: a zip of 65,000 entries must not fill the memory
    // with reasons.
    const skip = (name, why) => { if (out.skipped.length < 500) out.skipped.push({ name, why }); };
    let z;
    try { z = MB.imports.read.zip(buf); } catch (e) { skip('', (e && e.message) || 'it could not be read'); return out; }
    if (z.names.some(isConnection)) { out.connection = true; return out; }
    const manifest = z.names.find(isManifest);
    if (manifest) {
      try {
        const root = parseXml(new TextDecoder().decode(await z.read(manifest, LIMITS.pkgEntry)));
        const cfg = kid(kid(root, 'MissionPackageManifest'), 'Configuration');
        for (const p of (cfg ? cfg.kids : [])) if (own(p.attrs, 'name') === 'name') out.name = line(own(p.attrs, 'value'), 64);
      } catch (e) { /* no name in it: the file's own name is used */ }
    }
    let read_ = 0, entries = 0;
    for (const name of z.names) {
      if (isManifest(name)) continue;
      const ext = extOf(name);
      if (GEO_ENTRY.test(name)) { out.geo.push(name); continue; }
      if (GEO_PART.test(name)) continue;
      if (ext === 'kmz' || ext === 'json') { skip(name, 'a ' + ext + ' inside a package cannot be read: open it on its own'); continue; }
      if (ext !== 'cot' && ext !== 'xml') { skip(name, 'it is not a CoT file'); continue; }
      if (++entries > LIMITS.pkgEntries || read_ >= LIMITS.pkgTotal) { skip(name, 'the package holds too much'); continue; }
      let text = '';
      try { const b = await z.read(name, Math.min(LIMITS.pkgEntry, LIMITS.pkgTotal - read_)); read_ += b.length; text = new TextDecoder().decode(b); }
      catch (e) { skip(name, (e && e.message) || 'it could not be read'); continue; }
      // One event at a time: held only until the caller has made of it what it will (an object, or a list of events).
      let got = 0;
      const dropped = scan(text, ev => {
        got++;
        if (onEvent) return onEvent(ev);
        if (out.events.length >= LIMITS.events) return false;
        out.events.push(ev);
      });
      if (got) { if (dropped) skip(name, plural(dropped, 'event') + ' in it could not be read'); }
      else if (ext === 'xml') out.maps.push(name); // an .xml that holds no event: a map source, for that reader
      else skip(name, 'there is no CoT event in it');
    }
    return out;
  }

  /* ---------- telling a data package from any other zip ---------- */

  const CD_MAX = 4194304;   // bytes of a zip's central directory we will read
  const TAIL = 65557 + 64;  // the end record, with a comment of any length it may carry
  async function bytesOf(file, from, to) {
    if (file.slice) return new Uint8Array(await file.slice(from, to).arrayBuffer());
    const all = new Uint8Array(await file.arrayBuffer()); // (a stand-in without slice: the tests')
    return all.subarray(from, to);
  }
  // Whether a file is a TAK data package: a MANIFEST/manifest.xml in it, in any letter case. Only the end record and
  // the central directory are read, never the whole file - every dropped zip comes through here, and one of them can
  // be hundreds of megabytes of map tiles.
  async function isPackage(file) {
    const size = +file.size;
    if (!isFinite(size) || size < 22 || size > 4294967295) return false;
    const tailAt = Math.max(0, size - TAIL);
    const tail = await bytesOf(file, tailAt, size);
    const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return false;
    const count = tv.getUint16(eocd + 10, true), cdLen = Math.min(tv.getUint32(eocd + 12, true), CD_MAX), cdAt = tv.getUint32(eocd + 16, true);
    if (!count || cdAt + cdLen > size) return false;
    const cd = cdAt >= tailAt && cdAt + cdLen <= size ? tail.subarray(cdAt - tailAt, cdAt - tailAt + cdLen) : await bytesOf(file, cdAt, cdAt + cdLen);
    const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength), dec = new TextDecoder();
    let p = 0;
    for (let k = 0; k < count && p + 46 <= cd.length && dv.getUint32(p, true) === 0x02014b50; k++) {
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      if (isManifest(dec.decode(cd.subarray(p + 46, p + 46 + nlen)))) return true;
      p += 46 + nlen + xlen + clen;
    }
    return false;
  }
  // The files sorted into TAK data packages and the rest. Every file given comes back in exactly one of the two
  // lists, a file that cannot be read at all among the rest (the reader it goes to says why).
  async function sortPackages(files) {
    const tak = [], rest = [];
    for (const f of Array.from(files || [])) {
      let is = false;
      try { is = await isPackage(f); } catch (e) { is = false; }
      (is ? tak : rest).push(f);
    }
    return { tak, rest };
  }

  /* ---------- the app's two doors ---------- */

  const plural = (n, one, many) => n.toLocaleString() + ' ' + (n === 1 ? one : (many || one + 's'));
  const baseOf = name => String(name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const toast = (t, ms) => { if (MB.toast) MB.toast(t, ms); };
  const hasBridge = () => !!((typeof window !== 'undefined' && window.gengisDesktop && window.gengisDesktop.tak) || (MB.native && MB.native.tak));

  // The uids this project's own objects are known by in TAK: an event we sent, or one we imported already, is not
  // imported a second time.
  function knownUids() {
    const known = new Set();
    const ids = Object.keys(MB.featureLayers || {});
    for (const id of ids) {
      const l = MB.featureLayers[id];
      if (l && l.mb && l.mb.tak) known.add(l.mb.tak.uid);
      known.add('GenGIS-' + (MB.state ? MB.state.projectId : '') + '-' + id);
    }
    return known;
  }

  const MAX_COT = 4194304;          // bytes of one .cot file; a larger one is not read, and the app says so
  const MAX_IMPORT = 5000;          // objects in one import: as many as a file layer copied into the project, which
                                    // is asked about first for the same reason (a project that large is slow to edit)
  const MAX_IMPORT_POINTS = 400000; // points in one import, over all its objects: a bound on what a file can build

  /* .cot files and TAK data packages as a layer of objects: one import, one undo step. Never throws.
   * Each event is turned into its object as it is read and then dropped, so a file of a million events costs one
   * event's nodes at a time and not a million; the objects themselves are bounded by MAX_IMPORT and
   * MAX_IMPORT_POINTS. */
  async function openFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return 0;
    const now = Date.now(), known = knownUids(), style = MB.currentStyle;
    const geo = [], maps = [], feats = [], at = new Map(); // at: uid -> where its object is in feats
    const big = [];               // files too large to read at all, named in the message at the end
    let skipped = 0, here = 0, more = 0, dense = 0, points = 0, name = '', told = 0; // told: a file this already spoke about

    // One event, read and turned into an object here and now. The same uid twice in one file: the later event wins,
    // as it does on the wire; what the project already has is counted apart from what could not be read at all.
    // (it counts for itself and always answers yes, so that what the reader counts is what could not be read at all)
    const take = ev => {
      const r = read(ev, now);
      if (!r.item) { if (!r.remove) skipped++; return true; } // (a removal in a file has nothing here to remove)
      if (known.has(r.item.uid)) { here++; return true; }
      const d = toFeature(r.item, style);
      if (!d) { skipped++; return true; }
      const was = at.get(r.item.uid);
      if (was != null) {
        // The same uid again: the later event wins, and the points counted for the one it replaces go with it.
        if (r.item.time >= feats[was].time) { points += countPoints(d) - countPoints(feats[was].d); feats[was] = { d, time: r.item.time }; }
        return true;
      }
      // Past what one import may hold: counted as left out, and by which of the two bounds stopped it, apart from
      // what could not be read at all.
      if (feats.length >= MAX_IMPORT) { more++; return true; }
      if (points >= MAX_IMPORT_POINTS) { dense++; return true; }
      points += countPoints(d);
      at.set(r.item.uid, feats.length);
      feats.push({ d, time: r.item.time });
      return true;
    };

    for (const f of list) {
      try {
        if (/\.zip$/i.test(f.name || '')) {
          const r = await readPackage(await f.arrayBuffer(), take);
          if (r.connection) {
            toast(hasBridge() ? 'This is a connection package. Import it under Data, TAK.'
              : 'Connection packages work in the GenGIS desktop and Android apps.', 6000);
            told++;
            continue;
          }
          skipped += r.skipped.length;
          if (r.geo.length) geo.push(f);
          if (r.maps.length) maps.push(f);
          if (!name) name = r.name || baseOf(f.name);
        } else {
          // Never read, and named at the end (it must not look like a file with nothing in it, and a message of its
          // own would be gone by the time the import says what it did).
          if (+f.size > MAX_COT) { big.push(line(f.name, 64)); continue; }
          const dropped = scan(await f.text(), take); // (counted on its own: scan calls take, which counts as well)
          skipped += dropped;
          if (!name) name = baseOf(f.name);
        }
      } catch (e) { skipped++; }
    }
    // What another reader of the app knows better: a package may carry KML, GeoJSON and shapefiles, or map sources,
    // beside its events. They go the way a dropped file of that kind goes, and are no failure of this import.
    if (geo.length && MB.imports && MB.imports.openFiles) MB.imports.openFiles(geo, { routed: true }).catch(() => {});
    if (maps.length && MB.mapSources && MB.mapSources.importFiles) Promise.resolve(MB.mapSources.importFiles(maps)).catch(() => {});
    // What one file this large is called, or how many there were.
    const tooLarge = !big.length ? ''
      : (big.length === 1 ? '\u201c' + big[0] + '\u201d is too large' : plural(big.length, 'file') + ' are too large')
        + ' (' + Math.round(MAX_COT / 1048576) + ' MB at most)';
    const tail = (skipped ? ' · ' + skipped.toLocaleString() + ' skipped' : '')
      + (here ? ' · ' + here.toLocaleString() + ' already here' : '')
      + (more ? ' · ' + more.toLocaleString() + ' more left out (' + MAX_IMPORT.toLocaleString() + ' at a time)' : '')
      + (dense ? ' · ' + dense.toLocaleString() + ' left out (too many points for one import)' : '')
      + (tooLarge ? ' · ' + tooLarge : '');
    if (!feats.length) {
      if (here) toast('Already in this project: ' + plural(here, 'object') + (skipped ? ' · ' + skipped.toLocaleString() + ' skipped' : '') + (tooLarge ? ' · ' + tooLarge : ''), 5000);
      else if (tooLarge) toast(tooLarge + (skipped ? ' · ' + skipped.toLocaleString() + ' skipped' : ''), 6000);
      else if (!told && !geo.length && !maps.length) toast(skipped ? 'Nothing to import: ' + skipped.toLocaleString() + ' of it could not be read' : 'No TAK objects in it', 5000);
      return 0;
    }
    // As many objects as a file layer copied into the project: past that it is asked about, since a project that
    // large is slower to edit and to save.
    if (feats.length >= MAX_IMPORT) {
      const all = feats.length + more + dense; // what the file really holds, not only what will fit
      const q = more ? 'This file holds ' + plural(all, 'object') + '. Import the first ' + feats.length.toLocaleString() + '?'
        : 'Import ' + plural(feats.length, 'object') + ' into the project?';
      if (MB.ask && !(await MB.ask(q + ' Projects this large are slower to edit and save.', 'Import', 'Cancel', { yesIcon: 'copy' }))) return 0;
    }

    const layerName = (name || 'TAK').slice(0, 64);
    let added = 0;
    try {
      MB.batch(() => {           // one redraw, and one step of history for the whole import
        const layer = MB.createLayer(layerName);
        feats.forEach(x => {
          try { if (MB.restoreFeature(Object.assign({ layerId: layer.id }, x.d))) added++; } catch (e) { skipped++; }
        });
        if (MB.applyZOrder) MB.applyZOrder();
        MB.emit('layers'); MB.emit('features');
        const g = MB.groups && MB.groups[layer.id];
        // (the same close-up limit the file imports use for "Copy into the project": one marker must not land at
        //  the deepest zoom there is)
        if (g && MB.map && g.getBounds && g.getBounds().isValid()) MB.map.fitBounds(g.getBounds().pad(0.2), { maxZoom: 18 });
      });
    } catch (e) {
      toast('The objects could not be imported', 5000);
      return 0;
    }
    MB.commit('import TAK');
    toast('Imported ' + plural(added, 'object') + ' from \u201c' + layerName + '\u201d' + tail, 4500);
    return added;
  }
  // How many points an object stands on (a bound on what one import can build).
  function countPoints(d) {
    let n = 0;
    const stack = [d.latlngs];
    while (stack.length) {
      const x = stack.pop();
      if (!Array.isArray(x)) continue;
      if (typeof x[0] === 'number') { n++; continue; }
      for (const y of x) stack.push(y);
    }
    return n || 1;
  }

  // Every object of the project as a data package: hidden and locked ones too, and a text as it stands, exactly as
  // the GeoJSON export takes them. Pictures and SVG placements have no shape in TAK and are left out.
  async function exportPackage() {
    const now = Date.now(), evs = [];
    let pics = 0, cannot = 0, more = 0, simplified = 0;
    for (const id of Object.keys(MB.featureLayers || {})) {
      const l = MB.featureLayers[id], kind = l && l.mb && l.mb.type;
      if (kind === 'svg') { pics++; continue; }               // a picture or an SVG placement: no shape in TAK
      if (evs.length >= LIMITS.pkgEntries) { more++; continue; } // past what one package carries
      let ev = null;
      const lost = {};
      try { ev = fromFeature(MB.serializeFeature(l), { projectId: MB.state && MB.state.projectId, now, lost }); } catch (e) { ev = null; }
      if (!ev) { cannot++; continue; }                        // nothing TAK can be told about it (no shape left)
      if (lost.simplified) simplified++;                      // its holes, its other parts or some of its points stayed behind
      evs.push(ev);
    }
    if (!evs.length) {
      toast(pics || cannot ? 'Nothing to export: pictures and images cannot be sent to TAK'
        : 'Nothing to export: the project has no objects yet', 5000);
      return;
    }
    const name = ((MB.state && MB.state.projectName) || 'map').replace(/[^\w\- ]+/g, '_').trim().slice(0, 64) || 'map';
    let out;
    try { out = await MB.download(name + '.zip', new Blob([writePackage(evs, name)], { type: 'application/zip' })); }
    catch (e) { toast('The data package could not be written', 5000); return; }
    if (!out) return; // the app's share sheet: cancelled (it says so itself)
    toast('TAK data package exported (' + plural(evs.length, 'object') + ')'
      + (pics ? ' \u00b7 ' + plural(pics, 'picture') + ' left out' : '')
      + (cannot ? ' \u00b7 ' + plural(cannot, 'object') + ' left out' : '')
      + (more ? ' \u00b7 ' + more.toLocaleString() + ' more left out (' + LIMITS.pkgEntries.toLocaleString() + ' at a time)' : '')
      + (simplified ? ' \u00b7 ' + simplified.toLocaleString() + ' simplified' : ''), 4500);
  }


  MB.cot = {
    LIMITS, parse, parseOne, read, toXml, wire, fromFeature, toFeature, position, deleteEvent,
    affiliation, argb, color, teamColor,
    zip, writePackage, readPackage, sortPackages, openFiles, exportPackage
  };
})(window.MB);
