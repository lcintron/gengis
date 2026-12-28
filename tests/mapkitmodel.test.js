'use strict';
// The map kit's object model (js/mapkit/model.js, MB.kit): a marker, a line, a shape, a rectangle, a circle, a dot,
// an image on the ground, groups of them and a file of GeoJSON - each keeping its geometry, its options, its events
// and what it belongs to, under the names the app's code already calls.
//
// Here it is held to what it answers with no map and no library anywhere near it, including the shapes of answer the
// app depends on: a shape's points as rings inside a list, a group's box as the boxes of what is in it, a circle's
// box from its radius in meters. Whether those agree with the library the app is running on now is a question only a
// browser could put, and it was put and answered before the switch (MB.test.kitAgrees and
// tests/e2e/mapkit.spec.js, both deleted with the library they compared the kit against).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function loadKit() {
  const ctx = { window: {}, Math, Date, JSON, Number, isNaN, Array, Object, String, Error };
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js']) vm.runInContext(read(f), ctx, { filename: f });
  return ctx.window.MB.kit;
}
const K = loadKit();

const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)),
  `${what || ''}: ${a} is not ${b}`);
const ll = v => ({ lat: v.lat, lng: v.lng });
const box = b => ({ sw: ll(b.getSouthWest()), ne: ll(b.getNorthEast()) });
// Points however deeply they are nested, as plain numbers. (The kit runs in a sandbox of its own, so what it makes
// is compared by its contents and never by what it was made from: Array.from and the JSON round trip below bring a
// value back into this file's own.)
const deep = v => Array.isArray(v) ? Array.from(v, deep) : [v.lat, v.lng];

/* A circle's box, worked out again from the library's own Circle._project with none of the kit's code in the way,
 * in the pixels of whichever zoom is asked for. The answer is the same place at any zoom, so this is both how the
 * kit's own box is checked and how "the same at every zoom" is stated. */
function boxByTheFormula(place, mRadius, zoom) {
  const DEG = Math.PI / 180, lat = place[0], lng = place[1];
  const latR = (mRadius / 6371000) / DEG;
  const top = K.project([lat + latR, lng], zoom), bottom = K.project([lat - latR, lng], zoom);
  const mid = top.add(bottom).divideBy(2), lat2 = K.unproject(mid, zoom).lat;
  let lngR = Math.acos((Math.cos(latR * DEG) - Math.sin(lat * DEG) * Math.sin(lat2 * DEG)) /
    (Math.cos(lat * DEG) * Math.cos(lat2 * DEG))) / DEG;
  if (isNaN(lngR) || lngR === 0) lngR = latR / Math.cos(DEG * lat);
  const radius = mid.x - K.project([lat2, lng - lngR], zoom).x;
  const half = K.point(radius, (mid.y - top.y) || radius);
  return K.latLngBounds(K.unproject(mid.subtract(half), zoom), K.unproject(mid.add(half), zoom));
}
// The same box, edge for edge. A margin of a billionth of a degree - a tenth of a millimeter, which is the margin
// the library itself calls two places one place within - because the pixels of two zooms are not the same floats.
const sameBox = (got, want, what) => {
  for (const edge of ['getNorth', 'getSouth', 'getEast', 'getWest']) {
    assert.ok(Math.abs(got[edge]() - want[edge]()) < 1e-9,
      `${what}: ${edge} is ${got[edge]()}, not ${want[edge]()}`);
  }
};
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------------------------------------------------------------- markers */

test('a marker keeps its place, its icon and its options', () => {
  const icon = K.divIcon({ className: 'mb-ac', iconSize: [20, 20], html: '<b>x</b>' });
  const m = K.marker([40.5, -74.25], { icon, pane: 'mb-data-markers', alt: 'kept', title: 'one' });
  assert.deepEqual(ll(m.getLatLng()), { lat: 40.5, lng: -74.25 });
  assert.equal(m.getIcon(), icon);
  assert.equal(m.options.icon, icon, 'and it is in the options, where the app reads it');
  assert.equal(icon.options.html, '<b>x</b>', 'the icon keeps what it was given');
  assert.equal(icon.options.className, 'mb-ac');
  assert.equal(m.options.pane, 'mb-data-markers');
  assert.equal(m.options.alt, 'kept', 'an option of the app\'s own among them');
  assert.equal(m.options.title, 'one');
  assert.equal(m.options.keyboard, true, 'and the defaults of its kind');

  assert.equal(m.setLatLng([1, 2]), m, 'setLatLng hands the marker back');
  assert.deepEqual(ll(m.getLatLng()), { lat: 1, lng: 2 });
  const other = K.divIcon({ className: 'other' });
  assert.equal(m.setIcon(other), m);
  assert.equal(m.getIcon(), other);
  assert.equal(m.setOpacity(0.5), m);
  assert.equal(m.options.opacity, 0.5);
  assert.equal(m.setZIndexOffset(100), m);
  assert.equal(m.options.zIndexOffset, 100);
  assert.equal(m.getElement(), null, 'nothing is drawn, so there is no element');
  // one marker's options are its own
  assert.equal(K.marker([0, 0]).options.opacity, 1);
});

test('moving a marker says where it was', () => {
  const m = K.marker([1, 2]);
  let moved = null;
  m.on('move', e => { moved = e; });
  m.setLatLng([3, 4]);
  assert.deepEqual(ll(moved.oldLatLng), { lat: 1, lng: 2 });
  assert.deepEqual(ll(moved.latlng), { lat: 3, lng: 4 });
  assert.equal(moved.target, m);
});

/* ---------------------------------------------------------------- lines and shapes */

test('a line keeps its points and the box they fall in', () => {
  const l = K.polyline([[1, 2], [3, 4], [5, 6]], { color: '#fff', weight: 5 });
  assert.deepEqual(deep(l.getLatLngs()), [[1, 2], [3, 4], [5, 6]], 'one plain list of places');
  assert.deepEqual(box(l.getBounds()), { sw: { lat: 1, lng: 2 }, ne: { lat: 5, lng: 6 } });
  assert.equal(l.options.color, '#fff');
  assert.equal(l.options.weight, 5);
  assert.equal(l.options.fill, false, 'a line is not filled');
  assert.equal(l.isEmpty(), false);
  assert.equal(K.polyline([]).isEmpty(), true);
  assert.equal(K.polyline([]).getBounds().isValid(), false, 'and a line with no points has no box');

  assert.equal(l.setLatLngs([[10, 20], [30, 40]]), l);
  assert.deepEqual(deep(l.getLatLngs()), [[10, 20], [30, 40]]);
  assert.deepEqual(box(l.getBounds()), { sw: { lat: 10, lng: 20 }, ne: { lat: 30, lng: 40 } }, 'the box follows');
  l.addLatLng([5, 50]);
  assert.deepEqual(deep(l.getLatLngs()), [[10, 20], [30, 40], [5, 50]]);
  assert.deepEqual(box(l.getBounds()), { sw: { lat: 5, lng: 20 }, ne: { lat: 30, lng: 50 } });

  // a line of several parts keeps them nested
  const multi = K.polyline([[[1, 2], [3, 4]], [[10, 20], [30, 40]]]);
  assert.deepEqual(deep(multi.getLatLngs()), [[[1, 2], [3, 4]], [[10, 20], [30, 40]]]);
  assert.deepEqual(box(multi.getBounds()), { sw: { lat: 1, lng: 2 }, ne: { lat: 30, lng: 40 } });
});

test('a shape\'s points are always rings inside a list', () => {
  const p = K.polygon([[1, 2], [3, 4], [5, 2]]);
  assert.deepEqual(deep(p.getLatLngs()), [[[1, 2], [3, 4], [5, 2]]], 'one ring, inside a list');
  assert.equal(p.options.fill, true, 'and a shape is filled');
  // a shape with a hole: the outline first, then the hole
  const holed = K.polygon([[[0, 0], [0, 10], [10, 10], [10, 0]], [[2, 2], [2, 4], [4, 4], [4, 2]]]);
  assert.deepEqual(deep(holed.getLatLngs()), [[[0, 0], [0, 10], [10, 10], [10, 0]], [[2, 2], [2, 4], [4, 4], [4, 2]]]);
  assert.deepEqual(box(holed.getBounds()), { sw: { lat: 0, lng: 0 }, ne: { lat: 10, lng: 10 } });
  // several shapes in one: rings inside parts inside a list
  const multi = K.polygon([[[[0, 0], [0, 1], [1, 1]]], [[[5, 5], [5, 6], [6, 6]]]]);
  assert.deepEqual(deep(multi.getLatLngs()), [[[[0, 0], [0, 1], [1, 1]]], [[[5, 5], [5, 6], [6, 6]]]]);
  // and a point added goes onto the outer ring
  p.addLatLng([7, 8]);
  assert.deepEqual(deep(p.getLatLngs()), [[[1, 2], [3, 4], [5, 2], [7, 8]]]);
  // a ring written closed (as every file writes one) holds the same points as one drawn by hand
  assert.deepEqual(deep(K.polygon([[1, 2], [3, 4], [5, 2], [1, 2]]).getLatLngs()), [[[1, 2], [3, 4], [5, 2]]]);
  assert.deepEqual(deep(K.polygon([[[1, 2], [3, 4], [5, 2], [1, 2]]]).getLatLngs()), [[[1, 2], [3, 4], [5, 2]]]);
  // and a line is not a ring: its last point stays where it was written, even on top of its first
  assert.deepEqual(deep(K.polyline([[1, 2], [3, 4], [1, 2]]).getLatLngs()), [[1, 2], [3, 4], [1, 2]]);
});

test('a rectangle is its box of ground, as four corners in the order a project writes them', () => {
  const r = K.rectangle([[40, -75], [41, -74]]);
  assert.deepEqual(deep(r.getLatLngs()), [[[40, -75], [41, -75], [41, -74], [40, -74]]],
    'south-west, north-west, north-east, south-east');
  assert.deepEqual(box(r.getBounds()), { sw: { lat: 40, lng: -75 }, ne: { lat: 41, lng: -74 } });
  assert.equal(r.setBounds([[0, 0], [1, 1]]), r);
  assert.deepEqual(deep(r.getLatLngs()), [[[0, 0], [1, 0], [1, 1], [0, 1]]]);
  assert.deepEqual(box(r.getBounds()), { sw: { lat: 0, lng: 0 }, ne: { lat: 1, lng: 1 } });
  // built from a box the kit made, and from one of its own corners
  assert.deepEqual(deep(K.rectangle(K.latLngBounds([2, 3], [4, 5])).getLatLngs()), [[[2, 3], [4, 3], [4, 5], [2, 5]]]);
});

test('the middle of a line is halfway along it, and of a shape its middle by area', () => {
  // a line of two points: halfway between them
  const l = K.polyline([[0, 0], [0, 10]]);
  near(l.getCenter().lat, 0, 'lat of the middle of a line');
  near(l.getCenter().lng, 5, 'lng of the middle of a line');
  // and halfway by length, not by count: the long leg carries the middle
  const bent = K.polyline([[0, 0], [0, 1], [0, 21]]);
  near(bent.getCenter().lng, 10.5, 'the middle of a bent line is by length');
  // a square: its middle (in the projection, so a little north of the middle in degrees)
  const sq = K.polygon([[0, 0], [0, 10], [10, 10], [10, 0]]);
  near(sq.getCenter().lng, 5, 'lng of the middle of a square');
  assert.ok(sq.getCenter().lat > 5 && sq.getCenter().lat < 5.1, 'and its lat is its middle in the projection');
  // a shape with a hole takes its outer ring, and a shape of several parts its first
  assert.deepEqual(ll(K.polygon([[[0, 0], [0, 10], [10, 10], [10, 0]], [[2, 2], [2, 4], [4, 4]]]).getCenter()), ll(sq.getCenter()));
  // a line or a shape with no points at all has no middle to give (a shape holds one empty ring rather than no
  // points, so it gets as far as asking its empty box of ground - which is where the library stops too)
  assert.throws(() => K.polyline([]).getCenter(), /latlngs not passed/);
  assert.throws(() => K.polygon([]).getCenter());
});

test('a style written onto a line or a shape is its options', () => {
  const p = K.polygon([[1, 2], [3, 4], [5, 2]], { color: '#aaa' });
  assert.equal(p.setStyle({ color: '#bbb', fillOpacity: 0.7, dashArray: '5,5' }), p, 'setStyle hands it back');
  assert.equal(p.options.color, '#bbb');
  assert.equal(p.options.fillOpacity, 0.7);
  assert.equal(p.options.dashArray, '5,5');
  assert.equal(p.options.weight, 3, 'and what it was not told stays as it was');
  // the methods that only mean something to a drawing answer with the object and change nothing of its geometry
  for (const m of ['redraw', 'bringToFront', 'bringToBack']) assert.equal(p[m](), p, m + ' hands it back');
  assert.deepEqual(deep(p.getLatLngs()), [[[1, 2], [3, 4], [5, 2]]]);
  assert.equal(p.getElement(), null);
});

/* ---------------------------------------------------------------- circles and dots */

test('a dot of a size in pixels', () => {
  const c = K.circleMarker([40, -74], { radius: 4, color: '#fff', pane: 'mb-data' });
  assert.deepEqual(ll(c.getLatLng()), { lat: 40, lng: -74 });
  assert.equal(c.getRadius(), 4);
  assert.equal(c.options.pane, 'mb-data');
  assert.equal(c.setRadius(9), c);
  assert.equal(c.getRadius(), 9);
  assert.equal(c.options.radius, 9, 'the radius is in the options too');
  assert.equal(K.circleMarker([0, 0]).getRadius(), 10, 'and there is a default');
  // a style that carries a radius sets the radius, and one that does not leaves it
  c.setStyle({ color: '#000', radius: 6 });
  assert.equal(c.getRadius(), 6);
  c.setStyle({ color: '#111' });
  assert.equal(c.getRadius(), 6);
  assert.equal(c.options.color, '#111');
  assert.equal(c.getBounds, undefined, 'a dot has no box of ground: it is a size on screen, not on the ground');
});

test('a circle of a size on the ground, and the box it covers', () => {
  const c = K.circle([40, -74], { radius: 1000, color: '#0f0' });
  assert.deepEqual(ll(c.getLatLng()), { lat: 40, lng: -74 });
  assert.equal(c.getRadius(), 1000, 'in meters');
  assert.equal(c.setRadius(2500), c);
  assert.equal(c.getRadius(), 2500);
  assert.equal(K.circle([0, 0], 500).getRadius(), 500, 'a radius given on its own');
  assert.throws(() => K.circle([0, 0], { radius: NaN }), /radius cannot be NaN/);
  // a style never changes its radius (unlike a dot's)
  c.setStyle({ color: '#00f', radius: 5 });
  assert.equal(c.getRadius(), 2500);
  assert.equal(c.options.color, '#00f');

  // its box: the radius as degrees of latitude on the 6371000 m sphere, north and south of the middle
  const km = K.circle([40, -74], { radius: 1000 });
  const latR = (1000 / 6371000) / (Math.PI / 180);
  const b = km.getBounds();
  near(b.getNorth() - 40, latR, 'north of the middle');
  near(40 - b.getSouth(), latR, 'and as far south');
  assert.ok(b.getEast() - (-74) > latR, 'and wider in degrees of longitude, this far from the equator');
  near(b.getEast() - (-74), -74 - b.getWest(), 'the same each way');
  assert.equal(b.contains([40, -74]), true, 'the middle is inside it');
  // at the equator the box is square in degrees
  const eq = K.circle([0, 0], { radius: 1000 }).getBounds();
  near(eq.getNorth(), eq.getEast(), 'at the equator a degree north is a degree east');
  // a circle big enough to reach past the edge of the square world is held at that edge
  const polar = K.circle([84, 0], { radius: 500000 }).getBounds();
  near(polar.getNorth(), 85.0511287798, 'the top of the world, and no further');
  // and one whose whole height is past that edge: north and south land on the same pixel, and the library then
  // takes the circle's width for its height, so the box comes out square in the projection
  const past = K.circle([89.9, 0], { radius: 1 }).getBounds();
  const halfPx = (K.project([0, past.getEast()], 0).x - K.project([0, past.getWest()], 0).x) / 2;
  assert.ok(halfPx > 0, 'it has a width');
  const clamp = K.unproject([0, 0], 0).lat; // the very top of the world, which is where its middle landed
  assert.ok(past.getNorth() > clamp, 'its top reaches past the top of the world');
  assert.ok(past.getSouth() < clamp, 'and its bottom back down from there');
  near(past.getNorth(), K.unproject([0, -halfPx], 0).lat, 'as far up as it is wide');
  near(past.getSouth(), K.unproject([0, halfPx], 0).lat, 'and as far down');
  /* A circle of no size: a box of all but no size, around its own middle. Not exactly none, and not a fixed amount
   * either - how far east and west it reaches comes from an arc cosine of a quotient that is exactly 1 there, so
   * what comes back is the last bits of a float amplified without bound, and how far that is depends on the engine.
   * The language does not pin Math.exp, log, atan or sin at all: V8's became correctly rounded between Chromium 130
   * and 159, and on such an engine this box spans 2.4e-6 of a degree at the place below where an older engine gives
   * 7e-7. Both are right - the library gives the very same box on the very same engine (tests/e2e/mapkit.spec.js
   * compares them at a radius of zero, bit for bit, on a correctly rounded one) - so what is asked here is the
   * property and not one engine's number: it is the box the formula gives, it is small, and it is centered. */
  for (const where of [[10, 20], [0, 0], [-54.8019, -68.303], [60, 179.9], [-33.8688, 151.2093]]) {
    const b = K.circle(where, { radius: 0 }).getBounds();
    const span = Math.max(b.getNorth() - b.getSouth(), b.getEast() - b.getWest());
    sameBox(b, boxByTheFormula(where, 0, 0), `a circle of no size at ${where}`);
    assert.ok(span >= 0 && span < 1e-5, `a circle of no size at ${where} spans ${span} degrees, over a meter`);
    // (within the span itself, and the tenth of a millimeter a round trip through the projection costs)
    assert.ok(Math.abs(b.getCenter().lat - where[0]) <= span + 1e-9, 'around its own middle: lat');
    assert.ok(Math.abs(b.getCenter().lng - where[1]) <= span + 1e-9, 'around its own middle: lng');
  }
});

// A circle's box is worked out in pixels of the world, and the library works it out in pixels of the view: the two
// agree only because the answer does not depend on which zoom's pixels those are. That is what this holds.
test('a circle\'s box is the same place whichever zoom it is worked out in', () => {
  const at = [[40.7128, -74.006], [0, 0], [-33.8688, 151.2093], [84, 0], [-60, 179.99]];
  const radii = [0, 0.01, 1, 100, 1000, 50000, 1000000];
  for (const p of at) {
    for (const r of radii) {
      const b = K.circle(p, { radius: r }).getBounds();
      // the same arithmetic again, in the pixels of some other zooms
      for (const z of [3, 14, 19, 22]) sameBox(b, boxByTheFormula(p, r, z), `${p} of ${r} m at zoom ${z}`);
    }
  }
});

/* ---------------------------------------------------------------- an image on the ground */

test('an image on the ground keeps its address, its box and its look', () => {
  const img = K.imageOverlay('data:image/png;base64,AAAA', [[40, -75], [41, -74]], { opacity: 0.8, pane: 'mb-img' });
  assert.equal(img.getUrl(), 'data:image/png;base64,AAAA');
  assert.deepEqual(box(img.getBounds()), { sw: { lat: 40, lng: -75 }, ne: { lat: 41, lng: -74 } });
  assert.deepEqual(ll(img.getCenter()), { lat: 40.5, lng: -74.5 });
  assert.equal(img.options.opacity, 0.8);
  assert.equal(img.options.pane, 'mb-img');
  assert.equal(img.setUrl('other.png'), img);
  assert.equal(img.getUrl(), 'other.png');
  assert.equal(img.setBounds([[0, 0], [1, 1]]), img);
  assert.deepEqual(box(img.getBounds()), { sw: { lat: 0, lng: 0 }, ne: { lat: 1, lng: 1 } });
  assert.equal(img.setOpacity(0.25), img);
  assert.equal(img.options.opacity, 0.25);
  img.setStyle({ opacity: 0.5 });
  assert.equal(img.options.opacity, 0.5, 'a style sets its opacity');
  assert.equal(img.setZIndex(7), img);
  assert.equal(img.options.zIndex, 7);
  assert.equal(img.bringToFront(), img);
  assert.equal(img.bringToBack(), img);
  assert.equal(img.getElement(), null);
});

/* ---------------------------------------------------------------- groups */

test('a group holds objects, hands them back, and lets them go', () => {
  const g = K.layerGroup();
  const a = K.marker([1, 2]), b = K.marker([3, 4]);
  assert.equal(g.getLayers().length, 0);
  assert.equal(g.addLayer(a), g, 'addLayer hands the group back');
  g.addLayer(b);
  assert.equal(g.getLayers().length, 2);
  assert.equal(g.hasLayer(a), true);
  assert.equal(g.hasLayer(K.marker([0, 0])), false);
  assert.equal(g.hasLayer(null), false);
  assert.equal(g.getLayer(g.getLayerId(a)), a, 'found again by its own number');
  const seen = [];
  assert.equal(g.eachLayer(l => seen.push(l)), g);
  assert.deepEqual(seen, [a, b]);
  assert.equal(g.removeLayer(a), g);
  assert.equal(g.hasLayer(a), false);
  assert.deepEqual(Array.from(g.getLayers()), [b]);
  g.addLayer(a);
  assert.equal(g.clearLayers(), g);
  assert.equal(g.getLayers().length, 0);
  // built from a list, with options of its own
  const full = K.layerGroup([a, b], { alt: 'kept' });
  assert.equal(full.getLayers().length, 2);
  assert.equal(full.options.alt, 'kept');
  // the same object twice over is held once
  const once = K.layerGroup();
  once.addLayer(a); once.addLayer(a);
  assert.equal(once.getLayers().length, 1);
  // and removed by its number as well as by itself
  once.removeLayer(once.getLayerId(a));
  assert.equal(once.hasLayer(a), false);
});

/* ---------------------------------------------------------------- the map it is waiting for
 * There is no map in the kit yet. Everything about being on one is written against the contract at the top of
 * js/mapkit/model.js, and here that contract is a stub: the smallest map the model needs, so that the facade's real
 * one has something to be held to. Being on a map and being in a group are two different things, and the app
 * depends on that (js/features.js:235-237 takes an object off the map and puts it in a group). */

// The contract, to the letter and no kinder: anything that is not a layer is thrown over, `beforeAdd` is called
// where there is one, `onRemove` is called without asking whether there is one, and 'remove' is fired while the
// layer still knows its map (a tip closes itself there). `ready` false holds a layer back, as a map that cannot
// draw yet does, until `letReady()` - and a layer taken off while it was only waiting is dropped in silence, with
// the call it was queued for still made (what stops it is the hasLayer check inside _layerAdd, not the queue).
function stubMap(opts) {
  const map = new (K.Evented.extend({}))();
  map._layers = {};
  map.log = [];
  map.ready = !(opts && opts.notReady);
  const queued = [];
  map.letReady = () => { map.ready = true; while (queued.length) queued.shift()._layerAdd({ target: map }); };
  map.hasLayer = l => K.stamp(l) in map._layers;
  map.addLayer = function (layer) {
    if (!layer._layerAdd) throw new Error('The provided object is not a Layer.');
    const id = K.stamp(layer);
    if (map._layers[id]) return map;
    map._layers[id] = layer;
    layer._mapToAdd = map;
    if (layer.beforeAdd) { layer.beforeAdd(map); map.log.push('beforeAdd'); }
    map.log.push('add');
    if (map.ready) layer._layerAdd({ target: map }); else queued.push(layer);
    return map;
  };
  map.removeLayer = function (layer) {
    const id = K.stamp(layer);
    if (!map._layers[id]) return map;
    if (map.ready) layer.onRemove(map);
    delete map._layers[id];
    if (map.ready) { map.fire('layerremove', { layer }); layer.fire('remove'); }
    layer._map = layer._mapToAdd = null;
    map.log.push('remove');
    return map;
  };
  map.getPane = name => ({ pane: name });
  return map;
}

test('an object put on a map knows the map, and tells the map and itself', () => {
  const map = stubMap(), m = K.marker([1, 2]);
  const said = [];
  m.on('add remove', e => said.push(e.type));
  map.on('layeradd layerremove', e => said.push(e.type + ':' + (e.layer === m)));
  assert.equal(m.addTo(map), m, 'addTo hands the object back');
  assert.equal(map.hasLayer(m), true);
  assert.equal(m._map, map);
  assert.deepEqual(said, ['add', 'layeradd:true']);
  assert.equal(m.getPane().pane, 'markerPane', 'and the pane its options name is the map\'s');
  assert.equal(m.remove(), m, 'and remove does too');
  assert.equal(map.hasLayer(m), false);
  assert.equal(m._map, null);
  assert.deepEqual(said, ['add', 'layeradd:true', 'layerremove:true', 'remove']);
  // put on twice is on once
  m.addTo(map); m.addTo(map);
  assert.equal(Object.keys(map._layers).length, 1);
  // and an object that is on no map can still be told to leave
  assert.equal(K.marker([0, 0]).remove().getLatLng().lat, 0);
});

test('being in a group and being on a map are two different things', () => {
  const map = stubMap(), m = K.marker([1, 2]), g = K.featureGroup([m]);
  assert.equal(g.hasLayer(m), true);
  assert.equal(map.hasLayer(m), false, 'a group off the map puts nothing on it');

  // taken off the map, it stays in its group
  m.addTo(map);
  assert.equal(map.hasLayer(m), true);
  m.remove();
  assert.equal(map.hasLayer(m), false);
  assert.equal(g.hasLayer(m), true, 'remove() takes it off the map, not out of its group');

  // in two groups at once, and leaving one leaves the other alone
  const g2 = K.featureGroup([m]);
  assert.equal(g.hasLayer(m), true);
  assert.equal(g2.hasLayer(m), true);
  g2.removeLayer(m);
  assert.equal(g2.hasLayer(m), false);
  assert.equal(g.hasLayer(m), true);

  // a group put on the map puts what it holds on it, and takes it all off again
  g.addTo(map);
  assert.equal(map.hasLayer(m), true, 'the group carried its object onto the map');
  assert.equal(map.hasLayer(g), true);
  g.remove();
  assert.equal(map.hasLayer(m), false);
  assert.equal(g.hasLayer(m), true, 'and it is still in the group');

  // while the group is on the map, joining and leaving the group joins and leaves the map
  g.addTo(map);
  const later = K.marker([3, 4]);
  g.addLayer(later);
  assert.equal(map.hasLayer(later), true);
  g.removeLayer(later);
  assert.equal(map.hasLayer(later), false);
  g.clearLayers();
  assert.equal(map.hasLayer(m), false);
  assert.equal(g.getLayers().length, 0);
});

test('a group that is one thing: its box, its style and what it hears', () => {
  const g = K.featureGroup();
  const line = K.polyline([[0, 0], [1, 1]]);
  const dot = K.circleMarker([5, 5], { radius: 3 });
  const marker = K.marker([-2, -3]);
  g.addLayer(line); g.addLayer(dot); g.addLayer(marker);
  // what has a box of its own counts as its box, what has not counts as its one place
  assert.deepEqual(box(g.getBounds()), { sw: { lat: -2, lng: -3 }, ne: { lat: 5, lng: 5 } });
  assert.equal(K.featureGroup().getBounds().isValid(), false, 'an empty group has no box');

  // a style handed down to everything that takes one
  g.setStyle({ color: '#123456' });
  assert.equal(line.options.color, '#123456');
  assert.equal(dot.options.color, '#123456');
  assert.equal(marker.options.color, undefined, 'and not to a marker, which has no style');
  assert.equal(g.bringToFront(), g);
  assert.equal(g.bringToBack(), g);

  // it says when something joins and leaves
  const log = [];
  g.on('layeradd layerremove', e => log.push(e.type + ':' + (e.layer === marker ? 'marker' : 'other')));
  const extra = K.marker([9, 9]);
  g.addLayer(extra);
  g.removeLayer(marker);
  assert.deepEqual(log, ['layeradd:other', 'layerremove:marker']);

  // and it hears what the things inside it fire
  const clicks = [];
  g.on('click', e => clicks.push({ from: e.layer === line, type: e.type }));
  line.fire('click', { latlng: { lat: 0, lng: 0 } }, true);
  assert.deepEqual(clicks, [{ from: true, type: 'click' }]);
  // something that has left is no longer heard
  g.removeLayer(line);
  line.fire('click', {}, true);
  assert.equal(clicks.length, 1);
});

test('the same method on everything in a group', () => {
  const a = K.circleMarker([0, 0], { radius: 2 }), b = K.circleMarker([1, 1], { radius: 2 });
  const g = K.layerGroup([a, b]);
  assert.equal(g.invoke('setRadius', 7), g);
  assert.equal(a.getRadius(), 7);
  assert.equal(b.getRadius(), 7);
  // and on something that does not have it, nothing happens
  g.addLayer(K.marker([2, 2]));
  assert.equal(g.invoke('setRadius', 8), g);
});

/* ---------------------------------------------------------------- GeoJSON */

const FC = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { name: 'a dot' }, geometry: { type: 'Point', coordinates: [-74, 40] } },
    { type: 'Feature', properties: { name: 'a line' }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1], [2, 0]] } },
    { type: 'Feature', properties: { name: 'a shape' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 5], [5, 5], [5, 0], [0, 0]]] } }
  ]
};

test('a file of GeoJSON becomes the objects it describes', () => {
  const g = K.geoJSON(FC);
  const layers = g.getLayers();
  assert.equal(layers.length, 3);
  assert.deepEqual(ll(layers[0].getLatLng()), { lat: 40, lng: -74 }, 'a point becomes a marker, lat and lng the right way round');
  assert.deepEqual(deep(layers[1].getLatLngs()), [[0, 0], [1, 1], [0, 2]], 'a line becomes a line');
  assert.deepEqual(deep(layers[2].getLatLngs()), [[[0, 0], [5, 0], [5, 5], [0, 5]]],
    'and a shape a shape, with the closing point a file repeats dropped: a ring is closed by being a ring');
  assert.deepEqual(box(g.getBounds()), { sw: { lat: 0, lng: -74 }, ne: { lat: 40, lng: 5 } });
  // each object keeps the feature it came from, which is what the styling and the attribute table read
  assert.equal(layers[0].feature.properties.name, 'a dot');
  assert.equal(layers[2].feature.geometry.type, 'Polygon');
  // every kind of geometry a file can hold
  const shapes = {
    MultiPoint: { type: 'MultiPoint', coordinates: [[0, 0], [1, 1]] },
    MultiLineString: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] },
    MultiPolygon: { type: 'MultiPolygon', coordinates: [[[[0, 0], [0, 1], [1, 1], [0, 0]]], [[[5, 5], [5, 6], [6, 6], [5, 5]]]] },
    GeometryCollection: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }] }
  };
  assert.equal(K.geoJSON(shapes.MultiPoint).getLayers()[0].getLayers().length, 2, 'several points become a group of markers');
  assert.deepEqual(deep(K.geoJSON(shapes.MultiLineString).getLayers()[0].getLatLngs()), [[[0, 0], [1, 1]], [[2, 2], [3, 3]]]);
  assert.deepEqual(deep(K.geoJSON(shapes.MultiPolygon).getLayers()[0].getLatLngs()),
    [[[[0, 0], [1, 0], [1, 1]]], [[[5, 5], [6, 5], [6, 6]]]], 'each ring closed by being a ring');
  assert.equal(K.geoJSON(shapes.GeometryCollection).getLayers()[0].getLayers().length, 2);
  assert.throws(() => K.geoJSON({ type: 'Nonsense', coordinates: [] }), /Invalid GeoJSON/);
  // a height in the file is kept
  assert.equal(K.geoJSON({ type: 'Point', coordinates: [1, 2, 300] }).getLayers()[0].getLatLng().alt, 300);
  // and a bare geometry is a file of one object (which is how an import is measured for its box)
  assert.deepEqual(box(K.geoJSON(FC.features[2].geometry).getBounds()), { sw: { lat: 0, lng: 0 }, ne: { lat: 5, lng: 5 } });
});

test('a file of GeoJSON is read with the options the app reads it with', () => {
  const made = [];
  const g = K.geoJSON(FC, {
    pane: 'mb-data',
    alt: 'kept',
    style: f => ({ color: f.properties.name === 'a line' ? '#f00' : '#0f0', weight: 1 }),
    pointToLayer: (f, latlng) => K.circleMarker(latlng, { radius: 2, pane: 'mb-data' }),
    onEachFeature: (f, layer) => { made.push(f.properties.name); layer.options.alt = 'kept'; layer.bindTooltip(f.properties.name); },
    filter: f => f.properties.name !== 'nothing'
  });
  const layers = g.getLayers();
  assert.deepEqual(made, ['a dot', 'a line', 'a shape'], 'every feature went through onEachFeature');
  assert.equal(layers[0].getRadius(), 2, 'a point became what pointToLayer made');
  assert.equal(layers[1].options.color, '#f00', 'a line took the style the file asks for');
  assert.equal(layers[2].options.color, '#0f0');
  assert.equal(layers[2].options.pane, 'mb-data', 'and the options the whole file was read with');
  assert.equal(layers[2].options.alt, 'kept');
  assert.equal(layers[1].getTooltip().getContent(), 'a line', 'the tip it was given is kept');

  // a filter leaves features out
  const some = K.geoJSON(FC, { filter: f => f.properties.name === 'a shape' });
  assert.equal(some.getLayers().length, 1);
  // a style set afterwards reaches everything, and resetStyle puts the file's own back
  g.setStyle({ color: '#00f' });
  assert.equal(layers[1].options.color, '#00f');
  g.resetStyle();
  assert.equal(layers[1].options.color, '#f00');
  // more data added later
  assert.equal(g.addData({ type: 'Feature', properties: { name: 'later' }, geometry: { type: 'Point', coordinates: [9, 9] } }), g);
  assert.equal(g.getLayers().length, 4);
  assert.deepEqual(made[made.length - 1], 'later');
  // how a place is read can be replaced (a file in another axis order)
  const swapped = K.geoJSON({ type: 'Point', coordinates: [40, -74] }, { coordsToLatLng: c => K.latLng(c[0], c[1]) });
  assert.deepEqual(ll(swapped.getLayers()[0].getLatLng()), { lat: 40, lng: -74 });
});

/* ---------------------------------------------------------------- back out as GeoJSON */

test('an object writes itself back out as GeoJSON, in the shape the project saves', () => {
  const m = K.marker([40.123456789, -74.987654321]);
  assert.deepEqual(plain(m.toGeoJSON().geometry), { type: 'Point', coordinates: [-74.987654, 40.123457] }, 'six decimals by default');
  assert.deepEqual(plain(m.toGeoJSON(7).geometry), { type: 'Point', coordinates: [-74.9876543, 40.1234568] }, 'or as many as asked for');
  assert.deepEqual(plain(m.toGeoJSON(false).geometry.coordinates), [-74.987654321, 40.123456789], 'or none at all');
  assert.equal(m.toGeoJSON().type, 'Feature');
  assert.deepEqual(plain(K.marker([1, 2, 300]).toGeoJSON().geometry.coordinates), [2, 1, 300], 'a height is written too');

  assert.deepEqual(plain(K.polyline([[0, 0], [1, 2]]).toGeoJSON().geometry), { type: 'LineString', coordinates: [[0, 0], [2, 1]] });
  assert.deepEqual(plain(K.polyline([[[0, 0], [1, 2]], [[3, 4], [5, 6]]]).toGeoJSON().geometry),
    { type: 'MultiLineString', coordinates: [[[0, 0], [2, 1]], [[4, 3], [6, 5]]] });
  // a shape is closed on the way out: its first point again at the end
  assert.deepEqual(plain(K.polygon([[0, 0], [0, 5], [5, 5]]).toGeoJSON().geometry),
    { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 0]]] });
  assert.equal(K.polygon([[[[0, 0], [0, 1], [1, 1]]], [[[5, 5], [5, 6], [6, 6]]]]).toGeoJSON().geometry.type, 'MultiPolygon');
  // a rectangle, which is what the app writes at a precision of its own
  assert.deepEqual(plain(K.rectangle([[40, -75], [41, -74]]).toGeoJSON(7).geometry),
    { type: 'Polygon', coordinates: [[[-75, 40], [-75, 41], [-74, 41], [-74, 40], [-75, 40]]] });
  // a circle and a dot are each one point (their size is not part of the geometry)
  assert.deepEqual(plain(K.circle([40, -74], { radius: 500 }).toGeoJSON().geometry), { type: 'Point', coordinates: [-74, 40] });
  assert.deepEqual(plain(K.circleMarker([40, -74]).toGeoJSON().geometry), { type: 'Point', coordinates: [-74, 40] });
  // a group is a collection of what is in it
  const g = K.featureGroup([K.marker([1, 2]), K.polyline([[0, 0], [1, 1]])]);
  const out = g.toGeoJSON();
  assert.equal(out.type, 'FeatureCollection');
  assert.deepEqual(Array.from(out.features, f => f.geometry.type), ['Point', 'LineString']);
  // and an object read from a file writes the file's own properties back with it
  const read = K.geoJSON(FC).getLayers()[0].toGeoJSON();
  assert.equal(read.properties.name, 'a dot');
  assert.deepEqual(plain(read.geometry), { type: 'Point', coordinates: [-74, 40] });
});

/* ---------------------------------------------------------------- what only a drawing could answer */

test('the methods that belong to a drawing keep what they were given and answer with the object', () => {
  const m = K.marker([1, 2]);
  for (const name of ['bringToFront', 'bringToBack', 'setZIndexOffset', 'setOpacity']) {
    assert.equal(typeof m[name] === 'function' ? m[name](1) : m, m, name + ' hands the object back');
  }
  assert.equal(m.getPane(), null, 'there are no panes until it is on a map');
  assert.equal(m.getElement(), null);
  assert.equal(K.marker([1, 2], { attribution: 'a source' }).getAttribution(), 'a source');
});

/* ---------------------------------------------------------------- a tip and a bubble
 * The app does not only bind these: it takes the object back and writes into it (js/features.js:1056-1079 reads the
 * tooltip, sets its content and edits its options to move a measurement label). So they are objects, with the
 * library's own defaults under the options they were given, and they are closed, because being open means being on
 * a map. */

test('a tip is an object of its own: its content, its options over the defaults, and what it belongs to', () => {
  const m = K.marker([1, 2]);
  assert.equal(m.bindTooltip('<b>hi</b>', { sticky: true, className: 'mb-name-tip' }), m, 'bindTooltip hands the object back');
  const tt = m.getTooltip();
  assert.equal(tt.getContent(), '<b>hi</b>');
  assert.equal(tt.options.sticky, true, 'what it was given');
  assert.equal(tt.options.className, 'mb-name-tip');
  assert.equal(tt.options.permanent, false, 'and the defaults of a tip for everything else');
  assert.equal(tt.options.direction, 'auto');
  assert.equal(tt.options.opacity, 0.9);
  assert.deepEqual(Array.from(tt.options.offset), [0, 0]);
  assert.equal(tt.options.pane, 'tooltipPane');
  assert.equal(tt._source, m, 'and it knows whose tip it is');

  // the app writes into it: the content through the object, and the options directly
  assert.equal(tt.setContent('other'), tt, 'setContent hands the tip back');
  assert.equal(tt.getContent(), 'other');
  assert.equal(m.getTooltip().getContent(), 'other');
  Object.assign(tt.options, { direction: 'center', offset: [0, 9] });
  assert.equal(m.getTooltip().options.direction, 'center');
  assert.equal(m.setTooltipContent('again'), m);
  assert.equal(tt.getContent(), 'again');

  // bound again with no options of its own, it is the same tip with the same options: only the words change
  m.bindTooltip('words');
  assert.equal(m.getTooltip(), tt, 'the same tip');
  assert.equal(tt.getContent(), 'words');
  assert.equal(tt.options.direction, 'center', 'and the options it was shown with');
  // bound again with options, it is a new tip, and the old options are gone
  m.bindTooltip('fresh', { permanent: true });
  assert.notEqual(m.getTooltip(), tt);
  assert.equal(m.getTooltip().options.permanent, true);
  assert.equal(m.getTooltip().options.direction, 'auto', 'back to the default');

  assert.equal(m.unbindTooltip(), m);
  assert.equal(m.getTooltip(), null);
  assert.throws(() => m.isTooltipOpen(), 'an object with no tip is not asked whether its tip is open');
});

test('a tip is open only while it is on a map', () => {
  const m = K.marker([1, 2]).bindTooltip('hi');
  assert.equal(m.isTooltipOpen(), false);
  assert.equal(m.openTooltip(), m, 'openTooltip hands the object back');
  assert.equal(m.isTooltipOpen(), false, 'and opens nothing: the object is on no map');
  assert.equal(m.getTooltip().isOpen(), false);
  // toggling one off the map asks a map that is not there, as the library does
  assert.throws(() => m.toggleTooltip());

  // on a map it opens, and closing takes it off again
  const map = stubMap();
  m.addTo(map);
  m.openTooltip();
  assert.equal(m.isTooltipOpen(), true);
  assert.equal(map.hasLayer(m.getTooltip()), true, 'the tip is a layer of the map while it is open');
  assert.deepEqual(ll(m.getTooltip().getLatLng()), { lat: 1, lng: 2 }, 'placed where its object is');
  m.closeTooltip();
  assert.equal(m.isTooltipOpen(), false);
  assert.equal(map.hasLayer(m.getTooltip()), false);
  // a permanent tip opens the moment it is bound to an object that is already on the map
  m.bindTooltip('always', { permanent: true });
  assert.equal(m.isTooltipOpen(), true);
  // and binding over an open tip puts the old one away
  const was = m.getTooltip();
  m.bindTooltip('next', { permanent: false });
  assert.equal(map.hasLayer(was), false);
  assert.equal(m.isTooltipOpen(), false);
});

test('a bubble is the same kind of object, with a bubble\'s defaults', () => {
  const m = K.marker([1, 2]);
  assert.equal(m.bindPopup('<p>p</p>', { maxWidth: 320, closeButton: false }), m);
  const p = m.getPopup();
  assert.equal(p.getContent(), '<p>p</p>');
  assert.equal(p.options.maxWidth, 320);
  assert.equal(p.options.closeButton, false);
  assert.equal(p.options.minWidth, 50, 'and the defaults for the rest');
  assert.equal(p.options.autoPan, true);
  assert.equal(p.options.autoClose, true);
  assert.equal(p.options.pane, 'popupPane');
  assert.deepEqual(Array.from(p.options.offset), [0, 7]);
  assert.equal(p._source, m);
  assert.equal(m.isPopupOpen(), false, 'and an object with no bubble open says so without being asked twice');
  assert.equal(K.marker([0, 0]).isPopupOpen(), false, 'even with no bubble at all');
  assert.equal(m.openPopup(), m);
  assert.equal(m.isPopupOpen(), false, 'on no map, nothing opens');
  assert.equal(m.setPopupContent('x'), m);
  assert.equal(p.getContent(), 'x');
  assert.equal(m.closePopup(), m);
  assert.equal(m.unbindPopup(), m);
  assert.equal(m.getPopup(), null);

  // on a map: one bubble at a time unless it says otherwise
  const map = stubMap();
  const a = K.marker([1, 2]).bindPopup('a').addTo(map);
  const b = K.marker([3, 4]).bindPopup('b').addTo(map);
  a.openPopup();
  assert.equal(a.isPopupOpen(), true);
  b.openPopup();
  assert.equal(b.isPopupOpen(), true);
  assert.equal(a.isPopupOpen(), false, 'the first one closed itself');
  // one that does not close itself leaves the other open
  const c = K.marker([5, 6]).bindPopup('c', { autoClose: false }).addTo(map);
  c.openPopup();
  const d = K.marker([7, 8]).bindPopup('d').addTo(map);
  d.openPopup();
  assert.equal(c.isPopupOpen(), true);
  assert.equal(d.isPopupOpen(), true);
});

test('a tip or a bubble made on its own, with a place and content of its own', () => {
  const p = K.popup({ className: 'mb-data-popup', maxWidth: 330 }).setLatLng([40, -74]).setContent('hello');
  assert.equal(p.getContent(), 'hello');
  assert.deepEqual(ll(p.getLatLng()), { lat: 40, lng: -74 });
  assert.equal(p.options.className, 'mb-data-popup');
  assert.equal(p.options.maxWidth, 330);
  assert.equal(p.isOpen(), false);
  assert.equal(p.getElement(), undefined, 'nothing is drawn, so it has no box of its own');
  // made from a place rather than from options
  const atPlace = K.popup([10, 20], { className: 'x' });
  assert.deepEqual(ll(atPlace.getLatLng()), { lat: 10, lng: 20 });
  assert.equal(atPlace.options.className, 'x');
  // content given as an option is its content
  assert.equal(K.tooltip({ content: 'from the options' }).getContent(), 'from the options');
  // opened on a map, and closed off it again
  const map = stubMap();
  assert.equal(p.openOn(map), p);
  assert.equal(p.isOpen(), true);
  assert.equal(p.close(), p);
  assert.equal(p.isOpen(), false);
  // a tip handed to an object whole takes the extra options and the object
  const m = K.marker([1, 2]);
  const tip = K.tooltip({ direction: 'left' });
  m.bindTooltip(tip, { permanent: true });
  assert.equal(m.getTooltip(), tip);
  assert.equal(tip.options.direction, 'left', 'what it was made with');
  assert.equal(tip.options.permanent, true, 'and what it was bound with');
  assert.equal(tip._source, m);
});

test('a group\'s bubble opens over the first of its objects that is on the map', () => {
  const map = stubMap();
  const a = K.marker([1, 2]), b = K.marker([3, 4]);
  const g = K.featureGroup([a, b]).bindPopup('group');
  assert.equal(g.openPopup(), g);
  assert.equal(g.isPopupOpen(), false, 'nothing of it is on a map');
  g.addTo(map);
  g.openPopup();
  assert.equal(g.isPopupOpen(), true);
  assert.deepEqual(ll(g.getPopup().getLatLng()), { lat: 1, lng: 2 }, 'over the first one');
});

/* ---------------------------------------------------------------- the corners the review found uncovered */

test('a shape with no area at all still has a middle', () => {
  // every point in the same place: there is no area to take a centroid of, and the library falls back to the first
  // point rather than dividing by nothing
  const dot = K.polygon([[10, 20], [10, 20], [10, 20]]);
  assert.deepEqual(ll(dot.getCenter()), { lat: 10, lng: 20 });
  // three points on one line: the same, and not a NaN
  const line = K.polygon([[0, 0], [0, 5], [0, 10]]);
  assert.equal(Number.isFinite(line.getCenter().lat), true);
  assert.equal(Number.isFinite(line.getCenter().lng), true);
  near(line.getCenter().lng, 0, 'on the meridian it was drawn on');
  // and a line of points all in one place has its middle there too
  assert.deepEqual(ll(K.polyline([[1, 2], [1, 2]]).getCenter()), { lat: 1, lng: 2 });
});

test('a shape is empty when its first ring is, however the ring was written', () => {
  assert.equal(K.polygon([]).isEmpty(), true);
  assert.equal(K.polygon([[]]).isEmpty(), true);
  assert.equal(K.polygon([[], [[1, 2], [3, 4], [5, 2]]]).isEmpty(), true, 'an empty outline is an empty shape');
  assert.equal(K.polygon([[1, 2], [3, 4], [5, 2]]).isEmpty(), false);
  assert.equal(K.polygon([[[1, 2], [3, 4], [5, 2]]]).isEmpty(), false);
  // a line is empty only when it holds no points at all
  assert.equal(K.polyline([]).isEmpty(), true);
  assert.equal(K.polyline([[1, 2]]).isEmpty(), false);
});

test('a group holds one copy of an object, and knows it by its own number', () => {
  const g = K.featureGroup();
  const m = K.marker([1, 2]);
  const added = [];
  g.on('layeradd', e => added.push(e.layer));
  g.addLayer(m);
  g.addLayer(m);
  assert.equal(g.getLayers().length, 1, 'added twice, held once');
  assert.deepEqual(added, [m], 'and said so once');
  // by the number the group gave it
  const id = g.getLayerId(m);
  assert.equal(typeof id, 'number');
  assert.equal(g.hasLayer(id), true, 'asked by its number');
  assert.equal(g.getLayer(id), m);
  assert.equal(g.hasLayer(id + 1000), false);
  g.removeLayer(id);
  assert.equal(g.hasLayer(m), false);
  // taking out something that was never in it changes nothing and says nothing
  const removed = [];
  g.on('layerremove', e => removed.push(e.layer));
  g.removeLayer(K.marker([9, 9]));
  assert.deepEqual(removed, []);
});

test('the same method on everything in a group is handed the layer and nothing else', () => {
  const g = K.layerGroup([K.marker([1, 2]), K.marker([3, 4])]);
  const args = [];
  g.eachLayer(function () { args.push(arguments.length); });
  assert.deepEqual(args, [1, 1], 'the layer, and no index and no group after it');
  // which is what getLayers is built on: a list of layers, not of layers and numbers
  assert.equal(g.getLayers().length, 2);
  assert.equal(g.getLayers().every(l => l && typeof l.getLatLng === 'function'), true);
  // and the context it is called with is the one given
  const ctx = { seen: 0 };
  g.eachLayer(function () { this.seen++; }, ctx);
  assert.equal(ctx.seen, 2);
});

test('a file of GeoJSON: what each kind of feature carries through', () => {
  // a collection of geometries hands its feature's properties down to every object it is read as, so that the
  // file's own styling and its point-to-object rule see them
  const seen = [];
  const gc = K.geoJSON({
    type: 'Feature', properties: { name: 'a mixture', id: 7 },
    geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }] }
  }, { pointToLayer: (f, latlng) => { seen.push(f.properties.name); return K.circleMarker(latlng, { radius: 2 }); } });
  const inner = gc.getLayers()[0].getLayers();
  assert.equal(inner.length, 2, 'the collection became a group of two');
  assert.deepEqual(seen, ['a mixture'], 'the properties reached the point as it was made');
  assert.equal(inner[0].getRadius(), 2, 'and it was made the way the file asks for');
  assert.deepEqual(deep(inner[1].getLatLngs()), [[0, 0], [1, 1]]);
  assert.equal(gc.getLayers()[0].feature.properties.name, 'a mixture', 'the group keeps the feature it came from');

  // the options the file is read with reach a marker only when it is asked for
  const bare = K.geoJSON({ type: 'Point', coordinates: [1, 2] }, { title: 'from the file' });
  assert.equal(bare.getLayers()[0].options.title, '', 'by default a marker keeps its own');
  const inherited = K.geoJSON({ type: 'Point', coordinates: [1, 2] }, { title: 'from the file', markersInheritOptions: true });
  assert.equal(inherited.getLayers()[0].options.title, 'from the file');

  // a feature's own id is written back out with it
  const withId = K.geoJSON({ type: 'Feature', id: 'f-1', properties: { a: 1 }, geometry: { type: 'Point', coordinates: [1, 2] } });
  const out = plain(withId.getLayers()[0].toGeoJSON());
  assert.equal(out.id, 'f-1');
  assert.deepEqual(out.properties, { a: 1 });

  // a collection of geometries is written back out as the collection it was read from
  const nested = K.geoJSON({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature', properties: { name: 'inner' },
      geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'Point', coordinates: [3, 4] }] }
    }]
  });
  const written = plain(nested.toGeoJSON());
  assert.equal(written.type, 'FeatureCollection');
  assert.equal(written.features.length, 1, 'one feature, as it was read');
  assert.equal(written.features[0].geometry.type, 'GeometryCollection');
  assert.equal(written.features[0].geometry.geometries.length, 2);
  assert.equal(written.features[0].properties.name, 'inner');

  // a group inside a group, holding nothing read from a file, is written out as one flat list of features
  const outer = K.featureGroup([K.featureGroup([K.marker([1, 2]), K.marker([3, 4])]), K.marker([5, 6])]);
  const flat = plain(outer.toGeoJSON());
  assert.equal(flat.type, 'FeatureCollection');
  assert.equal(flat.features.length, 3, 'the group inside was flattened out');
  assert.deepEqual(flat.features.map(f => f.geometry.coordinates), [[2, 1], [4, 3], [6, 5]]);

  // several points read as one feature come back as the one geometry they were
  const mp = K.geoJSON({ type: 'Feature', properties: { name: 'dots' }, geometry: { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] } });
  const back = plain(mp.getLayers()[0].toGeoJSON());
  assert.equal(back.geometry.type, 'MultiPoint');
  assert.deepEqual(back.geometry.coordinates, [[1, 2], [3, 4]]);
  assert.equal(back.properties.name, 'dots');
});

test('a style sets an image\'s opacity, and an opacity of nothing at all does not', () => {
  const img = K.imageOverlay('x.png', [[0, 0], [1, 1]], { opacity: 0.8 });
  img.setStyle({ opacity: 0.4 });
  assert.equal(img.options.opacity, 0.4);
  // The library reads a style's opacity only when it is a value it counts as one, so an opacity of 0 is left out -
  // an image is made invisible with setOpacity(0), not with a style. Kept, so that a project drawn under the
  // library looks the same drawn under the kit.
  img.setStyle({ opacity: 0 });
  assert.equal(img.options.opacity, 0.4, 'a style saying zero changes nothing');
  assert.equal(img.setOpacity(0), img);
  assert.equal(img.options.opacity, 0, 'and setOpacity is how it is turned off');
  img.setStyle({ color: 'red' });
  assert.equal(img.options.opacity, 0, 'a style with no opacity at all leaves it alone');
});

test('a dot and a circle say when they are moved, and where from', () => {
  for (const make of [() => K.circleMarker([1, 2], { radius: 3 }), () => K.circle([1, 2], { radius: 500 })]) {
    const o = make();
    let seen = null;
    o.on('move', e => { seen = e; });
    o.setLatLng([3, 4]);
    assert.deepEqual(ll(seen.oldLatLng), { lat: 1, lng: 2 });
    assert.deepEqual(ll(seen.latlng), { lat: 3, lng: 4 });
    assert.equal(seen.target, o);
    assert.deepEqual(ll(o.getLatLng()), { lat: 3, lng: 4 });
  }
});

test('an event says what fired it, and a handler given the object itself is the object itself', () => {
  const g = K.featureGroup(), line = K.polyline([[0, 0], [1, 1]]);
  g.addLayer(line);
  let heard = null;
  g.on('click', e => { heard = e; });
  line.fire('click', {}, true);
  assert.equal(heard.target, g, 'the group is what the handler was called on');
  assert.equal(heard.sourceTarget, line, 'and the line is where it started');
  assert.equal(heard.layer, line);
  assert.equal(heard.propagatedFrom, line);

  // a handler given the object itself as its context is called on the object, and is not a second listener
  const m = K.marker([1, 2]);
  const seen = [];
  function handler() { seen.push(this === m); }
  m.on('x', handler, m);
  m.on('x', handler);
  m.fire('x');
  assert.deepEqual(seen, [true], 'one listener, called on the object');
  m.off('x', handler);
  m.fire('x');
  assert.deepEqual(seen, [true], 'and taken off by the same handler without naming the context');
});

test('a ring written closed to within a hair is closed', () => {
  // the last point on top of the first to within a billionth of a degree is the same point, and is dropped
  const ring = [[1, 2], [3, 4], [5, 2], [1 + 5e-10, 2 - 5e-10]];
  assert.deepEqual(deep(K.polygon(ring).getLatLngs()), [[[1, 2], [3, 4], [5, 2]]]);
  // a hair further out and it is a point of its own
  const open = [[1, 2], [3, 4], [5, 2], [1 + 1e-7, 2]];
  assert.equal(K.polygon(open).getLatLngs()[0].length, 4);
});

test('two boxes that only touch along an edge share no area', () => {
  const b = K.latLngBounds([40, -75], [41, -74]);
  assert.equal(b.overlaps(K.latLngBounds([40, -74], [41, -73])), false, 'touching along the east edge');
  assert.equal(b.intersects(K.latLngBounds([40, -74], [41, -73])), true);
  assert.equal(b.overlaps(K.latLngBounds([40, -76], [41, -75])), false, 'touching along the west edge');
  assert.equal(b.intersects(K.latLngBounds([40, -76], [41, -75])), true);
  assert.equal(b.overlaps(K.latLngBounds([41, -75], [42, -74])), false, 'touching along the north edge');
  assert.equal(b.overlaps(K.latLngBounds([39, -75], [40, -74])), false, 'touching along the south edge');
  assert.equal(b.overlaps(K.latLngBounds([40.5, -74.5], [41, -73])), true, 'and one that reaches in does');
});

test('a marker and an icon start with the defaults the library gives them', () => {
  const m = K.marker([1, 2]);
  assert.equal(m.options.pane, 'markerPane', 'a marker is drawn in the marker pane, not the overlay pane');
  assert.equal(m.options.shadowPane, 'shadowPane');
  assert.equal(m.options.bubblingMouseEvents, false);
  assert.equal(m.options.keyboard, true);
  assert.equal(m.options.alt, 'Marker');
  assert.equal(m.options.zIndexOffset, 0);
  // and with an icon, not with none
  const icon = m.getIcon();
  assert.ok(icon, 'a marker given no icon still has one');
  assert.deepEqual(Array.from(icon.options.iconSize), [25, 41]);
  assert.deepEqual(Array.from(icon.options.iconAnchor), [12, 41]);
  assert.deepEqual(Array.from(icon.options.popupAnchor), [1, -34]);
  assert.deepEqual(Array.from(icon.options.tooltipAnchor), [16, -28]);
  assert.equal(icon.options.iconUrl, 'marker-icon.png', 'addressed by name; the folder is read off the stylesheet when it is drawn');

  // an icon made of markup has the same anchors as any other icon, and its own size and class
  const div = K.divIcon({ html: '<b>x</b>' });
  assert.deepEqual(Array.from(div.options.iconSize), [12, 12]);
  assert.equal(div.options.className, 'mb-div-icon');
  assert.deepEqual(Array.from(div.options.popupAnchor), [0, 0]);
  assert.deepEqual(Array.from(div.options.tooltipAnchor), [0, 0]);
  assert.equal(div.options.crossOrigin, false);
  assert.equal(div.options.html, '<b>x</b>');
  // and one made with a size and anchor of its own keeps them
  const sized = K.divIcon({ className: 'mb-ac', iconSize: [20, 20], iconAnchor: [10, 10] });
  assert.deepEqual(Array.from(sized.options.iconSize), [20, 20]);
  assert.deepEqual(Array.from(sized.options.iconAnchor), [10, 10]);
  assert.equal(sized.options.className, 'mb-ac');
});

test('a shape of several parts, one of them a plain ring, is written out part by part', () => {
  // the shape the clipping work can hand back: one part nested, the next not
  const mixed = K.polygon([[[[0, 0], [0, 1], [1, 1]]], [[5, 5], [5, 6], [6, 6]]]);
  const out = plain(mixed.toGeoJSON(false));
  assert.equal(out.geometry.type, 'MultiPolygon');
  // Both parts are rings of real points. The flat part comes out one level shallower than the nested one - which is
  // what the library writes for a shape written that way, and what matters is that nothing comes out empty.
  assert.deepEqual(out.geometry.coordinates, [
    [[[0, 0], [1, 0], [1, 1], [0, 0]]],
    [[5, 5], [6, 5], [6, 6], [5, 5]]
  ], 'both parts are rings of points, not empty lists');
  // the same for a line of several parts where one part is a plain list
  const lines = K.polyline([[[0, 0], [1, 1]], [[2, 2], [3, 3]]]);
  assert.deepEqual(plain(lines.toGeoJSON(false)).geometry.coordinates, [[[0, 0], [1, 1]], [[2, 2], [3, 3]]]);
});

/* ---------------------------------------------------------------- a tip and a bubble follow their object
 * Not by anything drawn and not by any pointer: the object listens to itself. These six are what the app leans on -
 * the zoom rule taking an object out of its group and putting it back (js/features.js:276-281), a layer hidden and
 * shown with its measurement labels (js/store.js:227-230), a measured object deleted (js/features.js:381-383), and
 * a search pin whose bubble has to go with it (js/search.js:106-112). */

test('a permanent tip bound off the map opens when its object goes on', () => {
  const map = stubMap(), l = K.polyline([[0, 0], [0, 10]]);
  l.bindTooltip('1 km', { permanent: true });
  assert.equal(l.isTooltipOpen(), false, 'nothing is open while it is on no map');
  l.addTo(map);
  assert.equal(l.isTooltipOpen(), true);
  assert.equal(map.hasLayer(l.getTooltip()), true, 'the tip is a layer of the map now');
  assert.deepEqual(ll(l.getTooltip().getLatLng()), ll(l.getCenter()), 'over the middle of the line');
  // a tip that is not permanent waits to be hovered, which is the facade's business, so it does not open here
  const m = K.marker([1, 2]).bindTooltip('name');
  m.addTo(map);
  assert.equal(m.isTooltipOpen(), false);
});

test('a permanent tip opens when the group holding its object is shown, and closes when it is hidden', () => {
  const map = stubMap(), l = K.polyline([[0, 0], [0, 10]]), g = K.featureGroup([l]);
  l.bindTooltip('1 km', { permanent: true });
  assert.equal(l.isTooltipOpen(), false);
  g.addTo(map);
  assert.equal(l.isTooltipOpen(), true, 'the group carried it on, and the tip opened');
  map.removeLayer(g);
  assert.equal(l.isTooltipOpen(), false, 'and the tip went with it');
  assert.equal(map.hasLayer(l.getTooltip()), false);
  g.addTo(map);
  assert.equal(l.isTooltipOpen(), true, 'shown again, it is back');
});

test('an open tip closes when its object is taken off the map', () => {
  const map = stubMap(), l = K.polyline([[0, 0], [0, 10]]).addTo(map);
  l.bindTooltip('1 km', { permanent: true });
  const tt = l.getTooltip();
  assert.equal(l.isTooltipOpen(), true, 'bound while on the map, it opens at once');
  const said = [];
  map.on('tooltipclose', e => said.push(e.tooltip === tt));
  l.on('tooltipclose', e => said.push('the object heard it too: ' + (e.tooltip === tt)));
  map.removeLayer(l);
  assert.equal(l.isTooltipOpen(), false);
  assert.equal(map.hasLayer(tt), false);
  assert.deepEqual(said, [true, 'the object heard it too: true']);
  // and the tip is still the object's, to open again next time
  assert.equal(l.getTooltip(), tt);
  l.addTo(map);
  assert.equal(l.isTooltipOpen(), true);
});

test('a tip and a bubble follow the marker they belong to', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindTooltip('x', { permanent: true });
  m.bindPopup('p');
  m.openPopup();
  assert.equal(m.isTooltipOpen(), true);
  assert.equal(m.isPopupOpen(), true);
  m.setLatLng([5, 6]);
  assert.deepEqual(ll(m.getTooltip().getLatLng()), { lat: 5, lng: 6 }, 'the tip followed');
  assert.deepEqual(ll(m.getPopup().getLatLng()), { lat: 5, lng: 6 }, 'and so did the bubble');
  assert.equal(m.isTooltipOpen(), true);
  assert.equal(m.isPopupOpen(), true);
  // a tip bound but never opened follows too, so that it opens in the right place
  const other = K.marker([1, 2]).addTo(map).bindTooltip('y');
  other.setLatLng([7, 8]);
  other.openTooltip();
  assert.deepEqual(ll(other.getTooltip().getLatLng()), { lat: 7, lng: 8 });
});

test('an open bubble closes when its object is taken off the map', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindPopup('p').openPopup();
  const p = m.getPopup();
  const said = [];
  map.on('popupopen popupclose', e => said.push('map:' + e.type));
  m.on('popupopen popupclose', e => said.push('object:' + e.type));
  assert.equal(m.isPopupOpen(), true);
  map.removeLayer(m);
  assert.equal(m.isPopupOpen(), false);
  assert.equal(map.hasLayer(p), false);
  assert.deepEqual(said, ['map:popupclose', 'object:popupclose']);
  // and said both ways when it opens (js/tools.js:271 listens for popupopen)
  said.length = 0;
  m.addTo(map);
  m.openPopup();
  assert.deepEqual(said, ['map:popupopen', 'object:popupopen']);
});

test('the handlers a tip puts on its object are taken off again when it is unbound', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindTooltip('x', { permanent: true });
  m.unbindTooltip();
  assert.equal(m.getTooltip(), null);
  // nothing of the old tip is still listening: moving and taking the object off do not throw
  assert.doesNotThrow(() => { m.setLatLng([3, 4]); map.removeLayer(m); });
  // bound again, it follows again
  m.addTo(map);
  m.bindTooltip('y', { permanent: true });
  m.setLatLng([9, 9]);
  assert.deepEqual(ll(m.getTooltip().getLatLng()), { lat: 9, lng: 9 });
  assert.equal(m.isTooltipOpen(), true);
});

/* ---------------------------------------------------------------- the contract, read to the letter */

test('the map the model is written against', () => {
  const map = stubMap();
  // anything that is not a layer is not taken
  assert.throws(() => map.addLayer({ hello: 1 }), /not a Layer/);
  // every kind of object the kit makes goes on and comes off again, and the map never asks whether it has an onRemove
  const kinds = {
    marker: K.marker([1, 2]), polyline: K.polyline([[0, 0], [1, 1]]), polygon: K.polygon([[0, 0], [1, 1], [0, 1]]),
    rectangle: K.rectangle([[0, 0], [1, 1]]), circle: K.circle([1, 2], { radius: 50 }), dot: K.circleMarker([1, 2]),
    image: K.imageOverlay('x.png', [[0, 0], [1, 1]]), group: K.layerGroup([K.marker([3, 4])]),
    featureGroup: K.featureGroup([K.marker([5, 6])]), file: K.geoJSON({ type: 'Point', coordinates: [1, 2] }),
    tip: K.tooltip([1, 2]), bubble: K.popup([1, 2])
  };
  for (const [name, l] of Object.entries(kinds)) {
    assert.equal(typeof l.onAdd, 'function', name + ' has an onAdd');
    assert.equal(typeof l.onRemove, 'function', name + ' has an onRemove');
    l.addTo(map);
    assert.equal(map.hasLayer(l), true, name + ' went on');
    assert.doesNotThrow(() => map.removeLayer(l), name + ' came off');
    assert.equal(map.hasLayer(l), false);
    assert.equal(l._map, null);
  }
  // beforeAdd is called before the layer is told anything, when the layer has one
  const order = [];
  const Kind = K.Layer.extend({ beforeAdd() { order.push('beforeAdd ' + !!this._mapToAdd + ' ' + !this._map); }, onAdd() { order.push('onAdd'); } });
  const one = new Kind();
  one.on('add', () => order.push('add'));
  one.addTo(map);
  assert.deepEqual(order, ['beforeAdd true true', 'onAdd', 'add'], 'beforeAdd, then onAdd, then the object says so');
});

test('a layer held back by a map that cannot draw yet is told when it can', () => {
  const map = stubMap({ notReady: true });
  const m = K.marker([1, 2]).bindTooltip('x', { permanent: true });
  m.addTo(map);
  assert.equal(map.hasLayer(m), true, 'the map has taken it');
  assert.equal(m._mapToAdd, map);
  assert.equal(m._map, undefined, 'but has not drawn it, so the object does not know the map yet');
  assert.equal(m.isTooltipOpen(), false);
  // remove() reaches the map through _mapToAdd, which is the only thing it has
  const held = K.marker([3, 4]);
  held.addTo(map);
  held.remove();
  assert.equal(map.hasLayer(held), false, 'taken off again before it was ever drawn');
  map.letReady();
  assert.equal(m._map, map);
  assert.equal(m.isTooltipOpen(), true, 'and the permanent tip opens as it is drawn');
});

/* ---------------------------------------------------------------- the rest the review asked for */

test('unbinding a bubble leaves an open one where it is', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindPopup('p').openPopup();
  const p = m.getPopup();
  m.unbindPopup();
  assert.equal(m.getPopup(), null, 'the object has no bubble any more');
  assert.equal(p.isOpen(), true, 'but the one that was open is the map\'s now, and stays');
  assert.equal(map.hasLayer(p), true);
  assert.equal(m.isPopupOpen(), false);
  // unbinding a tip does close it
  m.bindTooltip('t', { permanent: true });
  const t = m.getTooltip();
  m.unbindTooltip();
  assert.equal(t.isOpen(), false);
  assert.equal(map.hasLayer(t), false);
});

test('a plain group has no place of its own to open a tip over', () => {
  const map = stubMap();
  const a = K.marker([1, 2]), b = K.marker([3, 4]);
  const plainGroup = K.layerGroup([a, b]).addTo(map);
  plainGroup.bindTooltip('g');
  assert.throws(() => plainGroup.openTooltip(), /Unable to get source layer LatLng/,
    'a layerGroup is a list of objects, not one thing: it has no middle');
  // a featureGroup is one thing, and opens over the first of its objects that is on the map
  const c = K.marker([5, 6]), d = K.marker([7, 8]);
  const one = K.featureGroup([c, d]).addTo(map);
  one.bindTooltip('g');
  one.openTooltip();
  assert.equal(one.isTooltipOpen(), true);
  assert.deepEqual(ll(one.getTooltip().getLatLng()), { lat: 5, lng: 6 });
  assert.equal(one.getTooltip()._source, c, 'and the tip belongs to that object, not to the group');
});

test('what the overlay calls answer with, and what opening one sets', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindTooltip('x');
  const t = m.getTooltip();
  // closeTooltip answers with the tip, not with the object (openTooltip answers with the object)
  m.openTooltip();
  assert.equal(m.closeTooltip(), t);
  assert.equal(m.openTooltip(), m);
  assert.equal(t._source, m, 'opening it says whose it is');
  // isOpen asks the map, so a tip dropped by the map is closed even though it still knows it
  assert.equal(t.isOpen(), true);
  map.removeLayer(t);
  assert.equal(t.isOpen(), false);
  assert.equal(m.isTooltipOpen(), false);
  // a bubble opens at its object's own place, not at the middle of its box
  const line = K.polyline([[0, 0], [0, 10]]).addTo(map);
  line.bindPopup('p').openPopup();
  assert.deepEqual(ll(line.getPopup().getLatLng()), ll(line.getCenter()), 'a line has no one place, so its middle');
  const dot = K.circleMarker([3, 4]).addTo(map);
  dot.bindPopup('p').openPopup();
  assert.deepEqual(ll(dot.getPopup().getLatLng()), { lat: 3, lng: 4 }, 'a dot has one place');
  const img = K.imageOverlay('x.png', [[0, 0], [2, 2]]).addTo(map);
  img.bindTooltip('i').openTooltip();
  assert.deepEqual(ll(img.getTooltip().getLatLng()), { lat: 1, lng: 1 }, 'an image: the middle of its box');
  // and a place asked for by name wins over all of them
  dot.openPopup([9, 9]);
  assert.deepEqual(ll(dot.getPopup().getLatLng()), { lat: 9, lng: 9 });
});

test('an icon of markup is an icon', () => {
  assert.equal(K.divIcon({ html: 'x' }) instanceof K.Icon, true);
  assert.equal(K.icon({ iconUrl: 'a.png' }) instanceof K.Icon, true);
  assert.equal(K.marker([1, 2]).getIcon() instanceof K.Icon.Default, true);
  assert.equal(K.marker([1, 2]).getIcon() instanceof K.Icon, true);
  assert.equal(K.divIcon({}) instanceof K.Icon.Default, false, 'but not the one a marker falls back to');
  // every marker falls back to the same one, as the library does (it is in the class's options)
  assert.equal(K.marker([1, 2]).getIcon(), K.marker([3, 4]).getIcon());
});

test('a group asked about nothing, and about the number zero', () => {
  const g = K.layerGroup([K.marker([1, 2])]);
  assert.equal(g.hasLayer(0), false, 'zero is a number, and no object is ever numbered zero');
  assert.equal(g.hasLayer(null), false);
  assert.equal(g.hasLayer(undefined), false);
  assert.equal(g.getLayer(0), undefined);
  // the numbers an object is given start at one, so zero can never be one of them
  assert.ok(g.getLayerId(K.marker([0, 0])) > 0);
});

/* ---------------------------------------------------------------- the handlers, said out loud
 * Everything a tip or a bubble does once it is bound is done by handlers the object puts on itself. These are the
 * corners of that: the handlers coming off again, the guard that lets them go back on, and what is said and to
 * whom when one opens and closes. */

test('the handlers a bubble puts on its object come off with it, and go back on when another is bound', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindPopup('p').openPopup();
  m.unbindPopup();
  assert.equal(m.getPopup(), null);
  // nothing of the old bubble is still listening: moving the marker would ask a bubble that is no longer there
  assert.doesNotThrow(() => m.setLatLng([3, 4]), 'moving it after the bubble is unbound');
  assert.doesNotThrow(() => map.removeLayer(m), 'and taking it off the map');

  // bound again, the handlers are back: it follows and it closes
  m.addTo(map);
  m.bindPopup('q').openPopup();
  m.setLatLng([7, 8]);
  assert.deepEqual(ll(m.getPopup().getLatLng()), { lat: 7, lng: 8 }, 'the new bubble follows');
  assert.equal(m.isPopupOpen(), true);
  map.removeLayer(m);
  assert.equal(m.isPopupOpen(), false, 'and closes with its object');
});

test('a tip hears for its object while it is open, and not after it has closed', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindTooltip('x', { permanent: true });
  const t = m.getTooltip(), heard = [];
  m.on('click', () => heard.push('click'));
  assert.equal(m.isTooltipOpen(), true);
  t.fire('click', {}, true);
  assert.deepEqual(heard, ['click'], 'a click on the tip is a click on the object it belongs to');
  m.closeTooltip();
  t.fire('click', {}, true);
  assert.deepEqual(heard, ['click'], 'and no longer, once it is closed');
  // open again and it hears again
  m.openTooltip();
  t.fire('click', {}, true);
  assert.deepEqual(heard, ['click', 'click']);
});

test('opening and closing a tip is said on the map and on the object, and reaches the group holding it', () => {
  const map = stubMap();
  const m = K.marker([1, 2]), g = K.featureGroup([m]).addTo(map);
  const said = [];
  map.on('tooltipopen tooltipclose', e => said.push('map:' + e.type + ':' + (e.tooltip === m.getTooltip())));
  m.on('tooltipopen tooltipclose', e => said.push('object:' + e.type));
  g.on('tooltipopen tooltipclose', e => said.push('group:' + e.type + ':' + (e.layer === m)));
  m.bindTooltip('x', { permanent: true });
  assert.deepEqual(said, ['map:tooltipopen:true', 'object:tooltipopen', 'group:tooltipopen:true'],
    'the map, the object, and the group the object is in');
  said.length = 0;
  m.closeTooltip();
  assert.deepEqual(said, ['map:tooltipclose:true', 'object:tooltipclose', 'group:tooltipclose:true']);

  // and a bubble the same way
  const saidP = [];
  map.on('popupopen popupclose', e => saidP.push('map:' + e.type));
  g.on('popupopen popupclose', e => saidP.push('group:' + e.type + ':' + (e.layer === m)));
  m.bindPopup('p').openPopup();
  m.closePopup();
  assert.deepEqual(saidP, ['map:popupopen', 'group:popupopen:true', 'map:popupclose', 'group:popupclose:true']);
});

test('a group\'s tip opens over whichever of its objects is on the map now', () => {
  const map = stubMap();
  const a = K.marker([1, 2]), b = K.marker([3, 4]);
  const g = K.featureGroup([a, b]);
  g.bindTooltip('g', { permanent: true });
  g.addTo(map);
  assert.deepEqual(ll(g.getTooltip().getLatLng()), { lat: 1, lng: 2 }, 'over the first one');
  assert.equal(g.getTooltip()._source, a, 'and the tip belongs to that object for as long as it is shown');
  // the group hidden, that object taken out, and the group shown again: the tip is over what is there now
  map.removeLayer(g);
  g.removeLayer(a);
  g.addTo(map);
  assert.deepEqual(ll(g.getTooltip().getLatLng()), { lat: 3, lng: 4 }, 'over the one that is left');
  assert.equal(g.getTooltip()._source, b, 'and not still the one that went');
});

test('a layer taken off while the map could not draw it yet is dropped in silence', () => {
  const map = stubMap({ notReady: true });
  const m = K.marker([1, 2]).bindTooltip('x', { permanent: true });
  const said = [];
  m.on('add remove tooltipopen tooltipclose', e => said.push(e.type));
  map.on('layeradd layerremove', e => said.push('map:' + e.type));
  m.addTo(map);
  assert.equal(map.hasLayer(m), true, 'the map has taken it');
  map.removeLayer(m);
  assert.deepEqual(said, [], 'nothing was said: it was never drawn, so there was nothing to undo');
  assert.equal(m._map, null);
  assert.equal(m.isTooltipOpen(), false, 'and no tip ever opened, so none is announced as closing');
  // the call it was queued for is made all the same, and finds it is no longer the map's
  map.letReady();
  assert.equal(m._map, null, 'still not on the map');
  assert.equal(map.hasLayer(m), false);
  assert.deepEqual(said, [], 'and still nothing said');
  // while a layer that stayed is told when the map can draw it
  const kept = K.marker([5, 6]).bindTooltip('y', { permanent: true });
  const map2 = stubMap({ notReady: true });
  kept.addTo(map2);
  map2.letReady();
  assert.equal(kept._map, map2);
  assert.equal(kept.isTooltipOpen(), true);
});

test('a tip is open because the map has it, not because it remembers one', () => {
  const map = stubMap(), m = K.marker([1, 2]).addTo(map);
  m.bindTooltip('x', { permanent: true });
  const t = m.getTooltip();
  assert.equal(t.isOpen(), true);
  assert.equal(t._map, map);
  // a map that drops a layer without telling it (which is all isOpen has to go on) leaves it closed
  delete map._layers[K.stamp(t)];
  assert.equal(t._map, map, 'the tip still remembers the map');
  assert.equal(t.isOpen(), false, 'but it is not open, because the map does not have it');
  assert.equal(m.isTooltipOpen(), false);
});
