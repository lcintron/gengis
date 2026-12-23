// The drawings the performance runs are measured on (tests/perf/perf.spec.js).
//
// Everything here is worked out from a seed, so the same number of objects is always the same project: two runs - and
// two map libraries - are measured against the same drawing, and a number from one can be read against the other's.
// The mixture is what a worked-on map looks like: 60% lines of 20 points, 20% polygons, 10% markers, 5% circles and
// 5% texts, spread over the view the spec puts the map at, so that nearly all of them are on screen at once.
'use strict';

const CENTER = { lat: 40, lng: -100 };   // where perf.spec.js puts the map
const SPREAD = { lat: 0.025, lng: 0.04 }; // about the view at zoom 14 on a 1280 x 800 window
const PALETTE = ['#e4572e', '#2f80ed', '#27ae60', '#9b51e0', '#f2c94c', '#00b8d9', '#eb5757', '#f2994a'];
const DASHES = ['solid', 'dashed', 'dotted'];
const PATTERNS = ['solid', 'solid', 'hachure', 'dots'];

// A seeded generator (xorshift32): small, and the same sequence in node and in a browser.
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

// A project of n objects, as MB.loadProject reads one. (Not named after what it makes: a call of that name reads as
// the map library being asked to turn a point into pixels, which tests/parity.test.js rejects in a browser suite.)
function drawing(n, seed) {
  const next = rng(seed || 20250101);
  const pick = list => list[Math.floor(next() * list.length)];
  const at = () => ({ lat: CENTER.lat + (next() * 2 - 1) * SPREAD.lat, lng: CENTER.lng + (next() * 2 - 1) * SPREAD.lng });
  const style = () => {
    const color = pick(PALETTE);
    return { color, weight: 1 + Math.floor(next() * 4), opacity: 1, dash: pick(DASHES),
      fill: true, fillColor: color, fillOpacity: 0.25, fillPattern: pick(PATTERNS) };
  };
  const features = [];
  const counts = { line: Math.round(n * 0.6), polygon: Math.round(n * 0.2), marker: Math.round(n * 0.1), circle: Math.round(n * 0.05) };
  counts.text = n - counts.line - counts.polygon - counts.marker - counts.circle;
  const add = f => features.push(Object.assign({ id: 'perf-' + features.length, layerId: 'perf' }, f));

  for (let i = 0; i < counts.line; i++) {           // a walk of 20 points, as a track or a route is
    const from = at(), pts = [];
    let lat = from.lat, lng = from.lng;
    for (let p = 0; p < 20; p++) { lat += (next() * 2 - 1) * 0.0008; lng += (next() * 2 - 1) * 0.0012; pts.push([lat, lng]); }
    add({ type: 'line', name: 'Line ' + i, style: style(), latlngs: pts });
  }
  for (let i = 0; i < counts.polygon; i++) {        // a five-cornered patch
    const from = at(), ring = [];
    for (let p = 0; p < 5; p++) ring.push([from.lat + (next() * 2 - 1) * 0.002, from.lng + (next() * 2 - 1) * 0.003]);
    add({ type: 'polygon', name: 'Area ' + i, style: style(), latlngs: [ring] });
  }
  for (let i = 0; i < counts.marker; i++) {
    const p = at();
    add({ type: 'marker', name: 'Point ' + i, style: Object.assign(style(), { markerShape: pick(['pin', 'dot', 'square']), markerSize: 14 }), latlng: [p.lat, p.lng] });
  }
  for (let i = 0; i < counts.circle; i++) {
    const p = at();
    add({ type: 'circle', name: 'Ring ' + i, style: style(), latlng: [p.lat, p.lng], radius: 60 + Math.round(next() * 300) });
  }
  for (let i = 0; i < counts.text; i++) {
    const p = at();
    add({ type: 'text', text: 'Label ' + i, style: Object.assign(style(), { textSize: 14, textColor: '#ffffff' }), latlng: [p.lat, p.lng] });
  }

  return {
    format: 'gengis-project', schema: 2, id: 'perf-' + n, name: 'Performance ' + n,
    units: { system: 'metric' },
    layers: [{ id: 'perf', name: 'Performance', visible: true, locked: false, grouped: false }],
    activeLayer: 'perf',
    view: { lat: CENTER.lat, lng: CENTER.lng, zoom: 14 },
    features
  };
}

// One shape with many points: what dragging a vertex of a big outline is measured on.
function bigPolygon(points, seed) {
  const next = rng(seed || 7);
  const ring = [];
  for (let i = 0; i < points; i++) {
    const a = i / points * Math.PI * 2, r = 0.012 + next() * 0.002;
    ring.push([CENTER.lat + Math.sin(a) * r * 0.7, CENTER.lng + Math.cos(a) * r]);
  }
  return { type: 'polygon', name: 'Big outline', latlngs: [ring],
    style: { color: '#2f80ed', weight: 2, opacity: 1, dash: 'solid', fill: true, fillColor: '#2f80ed', fillOpacity: 0.2, fillPattern: 'solid' } };
}

// Aircraft as a receiver reports them: n of them over the view, standing still so nothing moves of its own accord.
function aircraft(n, seed) {
  const next = rng(seed || 99);
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({
      hex: (0xa00000 + i).toString(16), flight: 'PERF' + i,
      lat: CENTER.lat + (next() * 2 - 1) * SPREAD.lat, lon: CENTER.lng + (next() * 2 - 1) * SPREAD.lng,
      alt_baro: 1000 + Math.round(next() * 38000), gs: 0, track: Math.round(next() * 359),
      category: 'A' + (1 + Math.floor(next() * 7)), seen: 0, seen_pos: 0
    });
  }
  return list;
}

module.exports = { drawing, bigPolygon, aircraft, CENTER };
