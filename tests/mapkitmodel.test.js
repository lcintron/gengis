'use strict';
// The map kit's object model (js/mapkit/model.js, MB.kit): a marker, a line, a shape, a rectangle, a circle, a dot,
// an image on the ground, groups of them and a file of GeoJSON - each keeping its geometry, its options, its events
// and what it belongs to, under the names the app's code already calls.
//
// Here it is held to what it answers with no map and no library anywhere near it, including the shapes of answer the
// app depends on: a shape's points as rings inside a list, a group's box as the boxes of what is in it, a circle's
// box from its radius in meters. Whether those agree with the library the app is running on now is a question only a
// browser can put (MB.test.kitAgrees, tests/e2e/mapkit.spec.js).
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
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------------------------------------------------------------- markers */

test('a marker keeps its place, its icon and its options', () => {
  const icon = K.divIcon({ className: 'mb-ac', iconSize: [20, 20], html: '<b>x</b>' });
  const m = K.marker([40.5, -74.25], { icon, pane: 'mb-data-markers', pmIgnore: true, title: 'one' });
  assert.deepEqual(ll(m.getLatLng()), { lat: 40.5, lng: -74.25 });
  assert.equal(m.getIcon(), icon);
  assert.equal(m.options.icon, icon, 'and it is in the options, where the app reads it');
  assert.equal(icon.options.html, '<b>x</b>', 'the icon keeps what it was given');
  assert.equal(icon.options.className, 'mb-ac');
  assert.equal(m.options.pane, 'mb-data-markers');
  assert.equal(m.options.pmIgnore, true);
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
  // and a circle of no size is a box of no size
  const none = K.circle([10, 20], { radius: 0 }).getBounds();
  near(none.getNorth(), 10);
  near(none.getSouth(), 10);
  near(none.getEast(), 20);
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
  const full = K.layerGroup([a, b], { pmIgnore: true });
  assert.equal(full.getLayers().length, 2);
  assert.equal(full.options.pmIgnore, true);
  // the same object twice over is held once
  const once = K.layerGroup();
  once.addLayer(a); once.addLayer(a);
  assert.equal(once.getLayers().length, 1);
  // and removed by its number as well as by itself
  once.removeLayer(once.getLayerId(a));
  assert.equal(once.hasLayer(a), false);
});

test('an object knows what it belongs to, and leaves it when told', () => {
  const g = K.layerGroup();
  const m = K.marker([1, 2]);
  assert.equal(m.addTo(g), m, 'addTo hands the object back');
  assert.equal(g.hasLayer(m), true);
  assert.equal(m.remove(), m, 'and remove does too');
  assert.equal(g.hasLayer(m), false);
  // removeFrom names the group it is to leave
  m.addTo(g);
  m.removeFrom(g);
  assert.equal(g.hasLayer(m), false);
  // and an object that belongs to nothing can still be told to leave
  assert.equal(K.marker([0, 0]).remove().getLatLng().lat, 0);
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
    pmIgnore: true,
    style: f => ({ color: f.properties.name === 'a line' ? '#f00' : '#0f0', weight: 1 }),
    pointToLayer: (f, latlng) => K.circleMarker(latlng, { radius: 2, pane: 'mb-data' }),
    onEachFeature: (f, layer) => { made.push(f.properties.name); layer.options.pmIgnore = true; layer.bindTooltip(f.properties.name); },
    filter: f => f.properties.name !== 'nothing'
  });
  const layers = g.getLayers();
  assert.deepEqual(made, ['a dot', 'a line', 'a shape'], 'every feature went through onEachFeature');
  assert.equal(layers[0].getRadius(), 2, 'a point became what pointToLayer made');
  assert.equal(layers[1].options.color, '#f00', 'a line took the style the file asks for');
  assert.equal(layers[2].options.color, '#0f0');
  assert.equal(layers[2].options.pane, 'mb-data', 'and the options the whole file was read with');
  assert.equal(layers[2].options.pmIgnore, true);
  assert.equal(layers[1].getTooltip().content, 'a line', 'the tip it was given is kept');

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
  assert.equal(m.bindTooltip('<b>hi</b>', { sticky: true, className: 'mb-name-tip' }), m);
  assert.equal(m.getTooltip().content, '<b>hi</b>');
  assert.equal(m.getTooltip().options.sticky, true, 'so that whatever draws it later knows how');
  assert.equal(m.openTooltip(), m);
  assert.equal(m.isTooltipOpen(), true);
  assert.equal(m.closeTooltip(), m);
  assert.equal(m.isTooltipOpen(), false);
  m.setTooltipContent('other');
  assert.equal(m.getTooltip().content, 'other');
  assert.equal(m.unbindTooltip(), m);
  assert.equal(m.getTooltip(), null);

  assert.equal(m.bindPopup('<p>p</p>', { maxWidth: 300 }), m);
  assert.equal(m.getPopup().content, '<p>p</p>');
  assert.equal(m.getPopup().options.maxWidth, 300);
  assert.equal(m.openPopup(), m);
  assert.equal(m.isPopupOpen(), true);
  assert.equal(m.closePopup(), m);
  assert.equal(m.unbindPopup(), m);
  assert.equal(m.getPopup(), null);

  assert.equal(m.getPane(), null, 'there are no panes until something draws');
  assert.equal(m.getElement(), null);
  assert.equal(K.marker([1, 2], { attribution: 'a source' }).getAttribution(), 'a source');
});
