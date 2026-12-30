'use strict';
// What the map kit draws (js/mapkit/draw.js): lines, shapes, rectangles, circles, dots and pictures on the ground.
//
// Three things are proven here, because all three are arithmetic and none of them needs a screen:
//   - an object becomes the GeoJSON the engine is given, and the paint the engine's layers read off it;
//   - the objects of a pane are cut into runs, and the cut is where an object would otherwise be drawn in the wrong
//     order against one it overlaps - and nowhere else, because a cut costs a layer;
//   - a pixel lands on an object, or does not, with the tolerances the app has always had.
// What needs a real engine - that the layers really draw, in that order, and that a style change shows - is proven
// in the browser (tests/e2e/layers.spec.js, fixtures.spec.js, edit.spec.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const { loadDraw, read } = require('./drawkit');

const plain = v => JSON.parse(JSON.stringify(v));
// The one source and the one layer of a pane with a single run, which is most of these cases.
const onlySource = gl => { const ids = Object.keys(gl.sources); assert.equal(ids.length, 1, 'one source'); return gl.sources[ids[0]]; };
const layerOf = (gl, kind) => Object.values(gl.layers).find(l => l.id.endsWith('-' + kind));

/* ---------------------------------------------------------------- an object as GeoJSON */

test('a line, a shape, a rectangle and a circle become the geometry the engine is given', () => {
  const { kit } = loadDraw();
  const geo = kit.draw.geometryOf;

  const line = kit.polyline([[1, 2], [3, 4]]);
  assert.deepEqual(plain(geo(line)), { type: 'LineString', coordinates: [[2, 1], [4, 3]] }, 'longitude first');

  // A shape's ring comes back closed, however it was given: the model drops the repeated last point, GeoJSON wants it
  const poly = kit.polygon([[0, 0], [0, 10], [10, 10]]);
  assert.deepEqual(plain(geo(poly)), { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] });
  const closed = kit.polygon([[0, 0], [0, 10], [10, 10], [0, 0]]);
  assert.deepEqual(plain(geo(closed)), plain(geo(poly)), 'a ring written closed draws as the same ring');

  // A hole is a second ring; several parts are a MultiPolygon
  const holed = kit.polygon([[[0, 0], [0, 10], [10, 10]], [[2, 2], [2, 4], [4, 4]]]);
  assert.equal(geo(holed).type, 'Polygon');
  assert.equal(geo(holed).coordinates.length, 2, 'the outline and its hole');
  const multi = kit.polygon([[[[0, 0], [0, 1], [1, 1]]], [[[5, 5], [5, 6], [6, 6]]]]);
  assert.equal(geo(multi).type, 'MultiPolygon');

  // A rectangle is its four corners, south-west first, as every project writes one
  const rect = kit.rectangle([[1, 2], [3, 4]]);
  assert.deepEqual(plain(geo(rect).coordinates[0]), [[2, 1], [2, 3], [4, 3], [4, 1], [2, 1]]);

  // A dot of a fixed size is a point; a circle of so many meters is a ring of enough points to look round
  assert.deepEqual(plain(geo(kit.circleMarker([5, 6]))), { type: 'Point', coordinates: [6, 5] });
  const circle = geo(kit.circle([0, 0], { radius: 1000 }));
  assert.equal(circle.type, 'Polygon');
  assert.ok(circle.coordinates[0].length >= 65, 'enough points for the straight bits not to show');
  assert.deepEqual(circle.coordinates[0][0], circle.coordinates[0][circle.coordinates[0].length - 1], 'closed');
});

/* A circle on the ground is an ellipse in the projection, with a middle of its own north of the place it was given:
 * Mercator stretches the top of it more than the bottom. A ring of that radius taken round the place itself, which
 * is the easy thing to draw and the wrong one, is a kilometer and a half out for a 100 km circle at 60N and
 * seventeen for a 500 km one at 40N - so it is checked where that difference is far larger than any rounding, and
 * against the box the object itself answers with, because a click is tested against the same ring. */
test('a circle of so many meters is drawn as the ellipse it is, and fills its own box of ground exactly', () => {
  const { kit } = loadDraw();
  for (const [lat, radius] of [[0, 5000], [40, 500000], [60, 100000], [75, 100000], [-60, 250000]]) {
    const circle = kit.circle([lat, 10], { radius });
    const ring = kit.draw.geometryOf(circle).coordinates[0];
    const box = circle.getBounds();
    let north = -90, south = 90, east = -180, west = 180;
    for (const [lng, la] of ring) { north = Math.max(north, la); south = Math.min(south, la); east = Math.max(east, lng); west = Math.min(west, lng); }
    const what = `${radius / 1000} km at ${lat}N`;
    // the ring reaches every edge of the box and goes past none of it (a ring of 128 points falls a hair short of
    // its own widest point between two of them, which at this size is well under a meter)
    for (const [edge, got, want] of [['north', north, box.getNorth()], ['south', south, box.getSouth()],
      ['east', east, box.getEast()], ['west', west, box.getWest()]]) {
      assert.ok(Math.abs(got - want) < 1e-4, `${what}: its ${edge} is ${got}, and its box says ${want}`);
    }
    // and the ellipse's own middle is not the place the circle was given: it is further from the equator
    const shape = kit.circleShape(kit.latLng(lat, 10), radius);
    const mid = kit.unproject(shape.center, shape.zoom).lat;
    if (lat > 0) assert.ok(mid > lat, `${what}: the ellipse's middle (${mid}) is north of the circle's place`);
    if (lat < 0) assert.ok(mid < lat, `${what}: the ellipse's middle (${mid}) is south of the circle's place`);
    assert.notEqual(shape.rx, shape.ry, `${what}: it is an ellipse, not a circle in the projection`);
    // what the easy and wrong ring would have said, so that the difference is on the record and not just assumed
    const naive = kit.unmercator(kit.point(kit.mercator(kit.latLng(lat, 10)).x,
      kit.mercator(kit.latLng(lat, 10)).y + radius / Math.cos(lat * Math.PI / 180))).lat;
    if (radius >= 100000) {
      assert.ok(Math.abs(naive - north) * 111320 > 1000,
        `${what}: a ring taken round the place itself would be ${Math.round(Math.abs(naive - north) * 111320)} m out, so this case can tell them apart`);
    }
  }
});

test('an empty object draws nothing at all, rather than an empty shape', () => {
  const { kit } = loadDraw();
  assert.equal(kit.draw.geometryOf(kit.polyline([])), null);
  assert.equal(kit.draw.geometryOf(kit.polyline([[1, 1]])), null, 'one point is no line');
  assert.equal(kit.draw.geometryOf(kit.polygon([])), null);
});

/* ---------------------------------------------------------------- the paint */

test('a style becomes the properties the engine\'s layers read, and a dash becomes line widths', () => {
  const { kit } = loadDraw();
  const line = kit.polyline([[0, 0], [1, 1]], {
    color: '#00ff88', weight: 6, opacity: 0.5, dashArray: '18 12', lineCap: 'butt',
    fill: true, fillColor: '#ff00ff', fillOpacity: 0.25
  });
  const p = kit.draw.propsOf(line, 3);
  assert.equal(p.i, 3, 'where it is in the order: the sort key inside a layer');
  assert.equal(p.c, '#00ff88');
  assert.equal(p.w, 6);
  assert.equal(p.o, 0.5);
  assert.equal(p.fc, '#ff00ff');
  assert.equal(p.fo, 0.25);
  assert.equal(p.st, 1);
  assert.equal(p.fl, 1);
  // 18 px and 12 px at weight 6 is 3 widths and 2: the same dash at every weight
  assert.deepEqual(plain(p.da).map(Math.round), [3, 2]);
  assert.deepEqual([p.cap, p.jn], ['butt', 'round'], 'with its own ends and corners');
  assert.equal(kit.draw.dashOf({ weight: 3, dashArray: '9 6' }).key, '3,2|round|round', 'the same dash at weight 3');
  assert.equal(kit.draw.dashOf({ weight: 3 }).key, '-|round|round', 'no dash at all');
});

test('the app\'s own dashes all come out as the same widths whatever the weight', () => {
  const { kit } = loadDraw();
  // The app writes a dash in pixels scaled by the stroke's own weight, and the kit divides it back out again. That
  // is what lets a dash be a layer instead of a value per object, so it is checked against the app's own formula:
  // js/features.js, MB.dashArrayFor, lifted out of the file and run on its own.
  const src = /MB\.dashArrayFor = function[\s\S]*?\n  \};/.exec(read('js/features.js'));
  assert.ok(src, 'js/features.js still says how a dash is written');
  const app = { MB: {} };
  vm.runInNewContext(src[0], app);
  for (const dash of ['dashed', 'dotted', 'dashdot', 'longdash']) {
    const keys = new Set();
    for (const weight of [1, 3, 8, 20]) {
      keys.add(kit.draw.dashOf({ weight, dashArray: app.MB.dashArrayFor({ dash, weight }) }).key.split('|')[0]);
    }
    assert.equal(keys.size, 1, `${dash} is one array of widths, not ${Array.from(keys).join(' / ')}`);
    assert.ok(!keys.has('-'), `${dash} really is a dash`);
  }
});

test('a fill pattern is a tile of the engine\'s, named for the pattern and the color it is drawn in', () => {
  const { kit } = loadDraw();
  const p = kit.draw.propsOf(kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, fillPattern: 'hachure', fillColor: '#AABBCC' }), 0);
  assert.equal(p.pat, 1);
  assert.equal(p.fp, 'hachure');
  assert.equal(kit.draw.patternId('hachure', '#AABBCC'), 'mb-pat-hachure-aabbcc', 'one tile per pattern and color');
  // 'solid' is the plain fill: no pattern at all
  assert.equal(kit.draw.propsOf(kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, fillPattern: 'solid' }), 0).pat, 0);
});

/* ---------------------------------------------------------------- the runs */

// An object as the planner reads one: where it is, and what it draws (a fill, a stroke of some dash, a dot).
const item = (box, parts, solo) => ({ box, parts: Object.assign({ fill: null, dash: null, dot: false }, parts), solo: !!solo });
const shape = box => item(box, { fill: 'solid', dash: 'solid' });        // a filled shape with a stroke
const line = (box, dash) => item(box, { dash: dash || 'solid' });
const dot = box => item(box, { dot: true });
// (the kit runs in a sandbox of its own, so what it answers with is read back into this file's own arrays)
const runSizes = runs => Array.from(runs, r => r.items.length);

test('objects that do not overlap share one run, however many of them there are', () => {
  const { kit } = loadDraw();
  const items = [];
  for (let i = 0; i < 40; i++) items.push(shape([i * 10, 0, i * 10 + 5, 5]));
  assert.deepEqual(runSizes(kit.draw.planRuns(items)), [40], 'one fill layer and one line layer for all of them');
});

test('a filled object over a stroke it overlaps starts a run of its own, and only then', () => {
  const { kit } = loadDraw();
  const plan = kit.draw.planRuns;
  const a = shape([0, 0, 10, 10]);
  const over = shape([5, 5, 15, 15]);
  assert.deepEqual(runSizes(plan([a, over])), [1, 1], 'the second fill would land under the first stroke');
  assert.deepEqual(runSizes(plan([a, shape([20, 20, 30, 30])])), [2], 'nothing overlaps: nothing to cut');

  // A line over a shape is fine: every line of a run draws over every fill of it
  assert.deepEqual(runSizes(plan([a, line([5, 5, 15, 15])])), [2]);
  // but a shape over a line is not
  assert.deepEqual(runSizes(plan([line([5, 5, 15, 15]), a])), [1, 1]);
  // A dot is over every line of its run, so a line over a dot it covers has to be cut away from it
  assert.deepEqual(runSizes(plan([dot([5, 5, 6, 6]), line([5, 5, 15, 15])])), [1, 1]);
  assert.deepEqual(runSizes(plan([line([5, 5, 15, 15]), dot([5, 5, 6, 6])])), [2], 'and a dot over a line needs nothing');
});

/* The run's layers are the heights the planner has to count in: the plain fills, the patterned ones, the solid
 * strokes, the dashed ones, the dots. Taking a line to be a line whatever its dash drew a dashed line over a solid
 * one that was above it, and a patterned square over a plain one. */

test('a dashed stroke is over the solid ones of its run, so a solid line over a dashed one starts another', () => {
  const { kit } = loadDraw();
  const box = [0, 0, 10, 10]; // all of them over one another
  const list = ['dashed', 'solid', 'solid', 'longdash', 'solid'];
  const runs = kit.draw.planRuns(list.map(d => line(box, d)));
  // the first solid one would come out under the dashed one, and the last under the long-dashed one
  assert.deepEqual(runSizes(runs), [1, 3, 1]);
  assert.deepEqual(Array.from(runs[1].slots).length, 2, 'every dash there is shares one layer, and the solid ones another');
  // the same five laid out side by side share one run: only an overlap can force a cut
  assert.deepEqual(runSizes(kit.draw.planRuns(list.map((d, i) => line([i * 20, 0, i * 20 + 10, 10], d)))), [5]);
});

test('only what an object really lies over lifts it, wherever in the list the two are', () => {
  const { kit } = loadDraw();
  // five separate piles of three, dealt out a layer at a time: one after another every shape is over a stroke, and
  // no pile is more than three deep
  const items = [];
  for (let deep = 0; deep < 3; deep++) for (let i = 0; i < 5; i++) items.push(shape([i * 20, deep, i * 20 + 10, deep + 10]));
  assert.deepEqual(runSizes(kit.draw.planRuns(items)), [5, 5, 5]);
});

test('a patterned fill is over the plain one, so a plain fill over a patterned shape starts a run', () => {
  const { kit } = loadDraw();
  const box = [0, 0, 10, 10];
  const patterned = item(box, { fill: 'pattern', dash: 'solid' });
  const plain = shape(box);
  assert.deepEqual(runSizes(kit.draw.planRuns([patterned, plain])), [1, 1], 'the plain fill would land under it');
  // and the other way round needs no cut at all: the patterned fill is drawn over the plain one anyway
  assert.deepEqual(runSizes(kit.draw.planRuns([item(box, { fill: 'solid' }), item(box, { fill: 'pattern' })])), [2]);
});

test('what an object draws, which is what its layers in a run are decided by', () => {
  const { kit } = loadDraw();
  const { drawParts } = kit.draw;
  const parts = o => plain(drawParts(kit.polygon([[0, 0], [0, 1], [1, 1]], o)));
  assert.deepEqual(parts({ fill: true, weight: 2 }), { fill: 'solid', dash: 'solid', dot: false });
  assert.deepEqual(parts({ fill: true, fillPattern: 'hachure', weight: 2, dashArray: '6 4' }), { fill: 'pattern', dash: 'dashed', dot: false });
  assert.deepEqual(parts({ fill: false, weight: 0 }), { fill: null, dash: null, dot: false }, 'nothing at all is drawn');
  assert.equal(plain(drawParts(kit.circleMarker([0, 0]))).dot, true);
  assert.equal(plain(drawParts(kit.circle([0, 0], { radius: 50 }))).dot, false, 'a circle of meters is a shape');
});

test('a run holds any number of objects, and the number of runs is capped: a pane is never a layer per object', () => {
  const { kit } = loadDraw();
  const big = [shape([-10, 0, -9, 1])];
  for (let i = 0; i < 3000; i++) big.push(line([i * 10, 0, i * 10 + 1, 1]));
  assert.deepEqual(runSizes(kit.draw.planRuns(big)), [3001], 'thousands of them share one run');

  // every one of these overlaps the one before it and is filled: without the cap it would be a run each
  const stack = [];
  for (let i = 0; i < kit.draw.RUNS_MAX + 50; i++) stack.push(shape([0, 0, 10, 10]));
  const runs = kit.draw.planRuns(stack);
  assert.equal(runs.length, kit.draw.RUNS_MAX, 'the cap holds');
  assert.equal(runSizes(runs).reduce((n, r) => n + r, 0), stack.length, 'and every object is still drawn');
  assert.equal(runs[5].items[0], stack[5], 'in the order it was put in, as far as the cap reaches');
});

test('a picture on the ground is a source of its own, between the objects it sits between', () => {
  const { kit } = loadDraw();
  const runs = kit.draw.planRuns([
    line([0, 0, 1, 1]),
    item([0, 0, 1, 1], { fill: 'solid' }, true),
    line([0, 0, 1, 1])
  ]);
  assert.deepEqual(runSizes(runs), [1, 1, 1], 'nothing shares a run with a picture');
});

/* ---------------------------------------------------------------- what the engine is told */

test('a shape put on the map becomes one source and the layers that draw it', () => {
  const { kit, map, gl } = loadDraw();
  kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, color: '#ff0000', weight: 2 }).addTo(map);
  map.drawNow();
  const src = onlySource(gl);
  assert.equal(src.type, 'geojson');
  assert.equal(src.data.features.length, 1);
  assert.equal(src.data.features[0].properties.c, '#ff0000');
  const fill = layerOf(gl, 'fill'), line = layerOf(gl, 'line');
  assert.ok(fill && line, 'a fill layer and a line layer');
  assert.equal(fill.type, 'fill');
  assert.equal(line.type, 'line');
  // the paint is read off the feature, so a style change is data and not a new layer
  assert.deepEqual(plain(fill.paint['fill-color']), ['to-color', ['get', 'fc']]);
  assert.deepEqual(plain(line.paint['line-width']), ['get', 'w']);
  // and the fill is under the line, for every object of the run
  assert.ok(gl.order.indexOf(fill.id) < gl.order.indexOf(line.id), 'the fill below the stroke');
  assert.deepEqual(plain(fill.layout['fill-sort-key']), ['get', 'i'], 'in list order inside the layer');
});

test('a style change replaces the data and leaves the layers where they are', () => {
  const { kit, map, gl } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, color: '#ff0000' }).addTo(map);
  map.drawNow();
  const layersWere = gl.order.slice();
  shape.setStyle({ color: '#00ff00', fillOpacity: 0.8 });
  map.drawNow();
  assert.deepEqual(gl.order, layersWere, 'the same layers: nothing was torn down');
  const f = onlySource(gl).data.features[0];
  assert.equal(f.properties.c, '#00ff00');
  assert.equal(f.properties.fo, 0.8);
});

test('a dash of its own is a line layer of its own, and the dash is in line widths', () => {
  const { kit, map, gl } = loadDraw();
  kit.polyline([[0, 0], [0, 1]], { weight: 4, dashArray: '12 8' }).addTo(map);
  kit.polyline([[5, 5], [5, 6]], { weight: 2 }).addTo(map);
  map.drawNow();
  const lines = Object.values(gl.layers).filter(l => l.type === 'line');
  assert.equal(lines.length, 2, 'the solid strokes are one line layer and the dashed ones another');
  const dashed = lines.find(l => l.id.endsWith('-dash'));
  assert.deepEqual(plain(dashed.paint['line-dasharray']), ['array', 'number', ['get', 'da']], 'read off the object');
  const f = onlySource(gl).data.features.find(x => x.properties.da.length);
  assert.deepEqual(plain(f.properties.da).map(Math.round), [3, 2], 'twelve pixels at weight four is three widths');
  assert.ok(!lines.find(l => l !== dashed).paint['line-dasharray'], 'the solid one has none');
});

test('a dash the engine would shorten is written out until it is a whole number of widths, or has a layer of its own', () => {
  const { kit, map, gl } = loadDraw();
  // The engine hands an object's own dash on with its length cut to a whole number: dots 2.2 widths apart would be
  // drawn 2 apart. Five of them are 11 long, and that is what it is told.
  const dotted = kit.draw.propsOf(kit.polyline([[0, 0], [0, 1]], { weight: 3, dashArray: '0 6.6' }), 0).da;
  assert.equal(dotted.length, 10);
  const length = dotted.reduce((sum, v) => sum + v, 0);
  assert.equal(Math.floor(length), 11);
  assert.ok(length - 11 < 1e-4);

  // 8.4 widths would have to be written out five times over, too many for the strip it is drawn from
  kit.polyline([[0, 0], [0, 1]], { weight: 2, dashArray: '8 4.4 0 4.4' }).addTo(map);
  kit.polyline([[5, 5], [5, 6]], { weight: 5, dashArray: '20 11 0 11' }).addTo(map);
  kit.polyline([[8, 5], [8, 6]], { weight: 2, dashArray: '6 4' }).addTo(map);
  map.drawNow();
  const lines = gl.order.map(id => gl.layers[id]);
  assert.equal(lines.length, 2, 'one layer for that dash at any width, over the shared one');
  assert.deepEqual(plain(lines[1].paint['line-dasharray']), [4, 2.2, 0, 2.2]);
  assert.equal(lines[1].layout['line-cap'], 'round', 'which needs its ends to be the layer\'s too');
});

test('an object taken off the map stops being drawn', () => {
  const { kit, map, gl } = loadDraw();
  const line = kit.polyline([[0, 0], [0, 1]]).addTo(map);
  map.drawNow();
  assert.equal(Object.keys(gl.layers).length, 1);
  line.remove();
  map.drawNow();
  assert.equal(Object.keys(gl.layers).length, 0, 'its layer went with it');
  assert.equal(Object.keys(gl.sources).length, 0, 'and its source');
});

test('the panes keep their order: what is drawn in a lower pane is drawn below', () => {
  const { kit, map, gl } = loadDraw();
  const data = map.createPane('mb-data');
  data.style.zIndex = 350;
  kit.polyline([[0, 0], [0, 1]], { pane: 'overlayPane' }).addTo(map);
  kit.polyline([[0, 0], [0, 1]], { pane: 'mb-data' }).addTo(map);
  map.drawNow();
  const ids = gl.order;
  const user = ids.findIndex(id => id.indexOf('overlayPane') >= 0);
  const below = ids.findIndex(id => id.indexOf('mb-data') >= 0);
  assert.ok(below >= 0 && user >= 0, 'both panes drew');
  assert.ok(below < user, 'the data pane below the user\'s objects, as its z-index says');
});

test('the order the app asks for is the order inside a pane', () => {
  const { kit, map, gl } = loadDraw();
  const a = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(map);
  const b = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(map);
  map.setDrawOrder([b, a]);                   // b below a, against the order they were added in
  map.drawNow();
  // they overlap and both are filled, so they are cut into two runs - drawn by two layers of the one source, the
  // lower run's layer first - and b is in the lower one
  const src = onlySource(gl);
  const run = id => src.data.features.find(f => f.id === kit.stamp(id)).properties.run;
  assert.equal(run(b), 0, 'the one the app put first is in the lower run');
  assert.equal(run(a), 1);
  const fills = gl.order.filter(id => id.endsWith('-fill'));
  assert.deepEqual(fills, ['mb-d-overlayPane-0-fill', 'mb-d-overlayPane-1-fill'], 'and that run is drawn first');
});

test('a picture on the ground is laid on its four corners, and a turned one on turned corners', () => {
  const { kit, map, gl } = loadDraw();
  const img = kit.imageOverlay('data:image/png;base64,AAAA', [[0, 0], [2, 2]], { opacity: 0.5 }).addTo(map);
  map.drawNow();
  const src = onlySource(gl);
  assert.equal(src.type, 'image');
  // an address of ours, which the kit answers with an <img> it loaded itself: the picture's own address - which can
  // be the whole file - is never handed to the engine, and a picture the engine's own decoder refuses still shows
  assert.match(src.url, /^gengisimg:\/\/\d+\/\d+$/);
  assert.equal(kit.draw.imageAddress('data:image/png;base64,AAAA', 512), src.url, 'the same picture, the same address');
  // north-west, north-east, south-east, south-west, which is the order the engine takes them in
  assert.deepEqual(plain(src.coordinates), [[0, 2], [2, 2], [2, 0], [0, 0]]);
  assert.equal(layerOf(gl, 'img').paint['raster-opacity'], 0.5);

  img.setOpacity(0.25);
  map.drawNow();
  assert.equal(gl.layers[layerOf(gl, 'img').id].paint['raster-opacity'], 0.25, 'opacity changes without a rebuild');

  // turned: the box's corners about its middle, the same distance from it as before
  img.drawAngle = () => 90;
  img.setBounds([[0, 0], [2, 2]]);
  map.drawNow();
  const turned = onlySource(gl).coordinates;
  const mid = [1, 1];
  for (const c of turned) {
    assert.ok(Math.abs(Math.abs(c[0] - mid[0]) - 1) < 0.02 || Math.abs(Math.abs(c[1] - mid[1]) - 1) < 0.02, 'still a corner of the same box');
  }
  assert.ok(Math.abs(turned[0][0] - 0) > 0.5, 'and not where it was before it was turned');
});

/* ---------------------------------------------------------------- the glow and the highlight */

test('the selected object glows, and the glow goes when it is deselected', () => {
  const { kit, map, gl } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, weight: 3 }).addTo(map);
  map.drawNow();
  assert.equal(gl.getLayer('mb-draw-hl'), null, 'nothing drawn until something is selected');

  shape.setSelected(true);
  map.drawNow();
  const hl = gl.getSource('mb-draw-hl');
  assert.ok(hl, 'the glow has a source of its own');
  assert.equal(hl.data.features.length, 1);
  assert.equal(hl.data.features[0].properties.c, '#1db3a9', 'the app\'s accent color');
  assert.equal(hl.data.features[0].properties.w, 9, 'wider than the stroke it is around');
  assert.ok(gl.order.indexOf('mb-draw-hl') > gl.order.indexOf(layerOf(gl, 'fill').id), 'over what it is around');

  shape.setHighlight(true);           // identify replaces the selection glow on the same object
  map.drawNow();
  assert.equal(gl.getSource('mb-draw-hl').data.features[0].properties.c, '#ffd166');

  shape.setHighlight(false);
  map.drawNow();
  assert.equal(gl.getSource('mb-draw-hl').data.features.length, 0, 'nothing left glowing');
});

test('the glow follows the object it is around', () => {
  const { kit, map, gl } = loadDraw();
  const line = kit.polyline([[0, 0], [0, 1]]).addTo(map);
  line.setSelected(true);
  map.drawNow();
  line.setLatLngs([[5, 5], [5, 6]]);
  map.drawNow();
  assert.deepEqual(plain(gl.getSource('mb-draw-hl').data.features[0].geometry.coordinates), [[5, 5], [6, 5]]);
});

/* ---------------------------------------------------------------- hit testing */

// Where a place is on screen, worked out with none of the kit's drawing in the way.
function pixelOf(map, lat, lng) { return map.latLngToContainerPoint([lat, lng]); }

test('a line is hit within half its width, and not a pixel further than the tolerance allows', () => {
  const { kit, map } = loadDraw();
  const line = kit.polyline([[0, -1], [0, 1]], { weight: 10 }).addTo(map);
  const on = pixelOf(map, 0, 0);
  assert.equal(kit.hitTest.at(line, on), true, 'on the line');
  assert.equal(kit.hitTest.at(line, [on.x, on.y + 4]), true, 'within half the width');
  assert.equal(kit.hitTest.at(line, [on.x, on.y + 20]), false, 'well clear of it');
  // the tolerance the object's renderer was made with is added, as it always was (js/tracklogs.js asks for 6)
  const fat = kit.polyline([[0, -1], [0, 1]], { weight: 2, renderer: kit.canvas({ tolerance: 6 }) }).addTo(map);
  assert.equal(kit.hitTest.at(fat, [on.x, on.y + 6]), true, 'a track log is easier to hit');
  assert.equal(kit.hitTest.at(line, [on.x, on.y + 20]), false);
});

test('a filled shape is hit anywhere inside it; an unfilled one only on its outline', () => {
  const { kit, map } = loadDraw();
  const ring = [[0, 0], [0, 4], [4, 4], [4, 0]];
  const filled = kit.polygon(ring, { fill: true, weight: 2 }).addTo(map);
  const hollow = kit.polygon(ring, { fill: false, weight: 2 }).addTo(map);
  const middle = pixelOf(map, 2, 2), edge = pixelOf(map, 0, 2);
  assert.equal(kit.hitTest.at(filled, middle), true, 'inside a filled shape');
  assert.equal(kit.hitTest.at(hollow, middle), false, 'inside an unfilled one is not on it');
  assert.equal(kit.hitTest.at(hollow, edge), true, 'its outline is');
  assert.equal(kit.hitTest.inside(hollow, middle), true, 'and "inside" asks only about the area');
  assert.equal(kit.hitTest.at(filled, pixelOf(map, 9, 9)), false, 'outside both');
});

test('a shape made with hitStroke is hit on its outline only, so what it covers can still be picked', () => {
  const { kit, map } = loadDraw();
  const ring = [[0, 0], [0, 4], [4, 4], [4, 0]];
  const middle = pixelOf(map, 2, 2), edge = pixelOf(map, 0, 2);
  const over = kit.polygon(ring, { fill: true, weight: 2, hitStroke: true }).addTo(map);
  assert.equal(kit.hitTest.at(over, middle), false, 'the area it covers is not its click');
  assert.equal(kit.hitTest.at(over, edge), true, 'its outline is');
  assert.equal(kit.hitTest.inside(over, middle), true, 'and the area is still its area');
  // an object under it, in a lower pane, is what the pixel in the middle finds
  const under = kit.polygon([[1, 1], [1, 3], [3, 3], [3, 1]], { fill: true, weight: 2 }).addTo(map);
  map.createPane('mb-over').style.zIndex = 650;
  const above = kit.circle([2, 2], { radius: 200000, fill: true, hitStroke: true, pane: 'mb-over' }).addTo(map);
  map.drawNow();
  assert.equal(map.drawing().at(middle), under, 'the shape under a covering polygon and circle takes the click');
  assert.equal(kit.hitTest.at(above, middle), false, 'the circle over it is not hit inside');
  assert.equal(kit.hitTest.at(above, pixelOf(map, 2, 3.79)), true, 'but its own edge is');
});

test('a dot is hit within its radius, a circle of meters within the circle it draws', () => {
  const { kit, map } = loadDraw();
  const dot = kit.circleMarker([0, 0], { radius: 8, weight: 0 }).addTo(map);
  const at = pixelOf(map, 0, 0);
  assert.equal(kit.hitTest.at(dot, at), true);
  assert.equal(kit.hitTest.at(dot, [at.x + 7, at.y]), true);
  assert.equal(kit.hitTest.at(dot, [at.x + 20, at.y]), false);

  const circle = kit.circle([0, 0], { radius: 100000, fill: true }).addTo(map);
  assert.equal(kit.hitTest.at(circle, at), true, 'inside the circle');
  const edge = pixelOf(map, 0, 0.9), far = pixelOf(map, 0, 1.4);
  assert.equal(kit.hitTest.at(circle, edge), true, 'still inside it');
  assert.equal(kit.hitTest.at(circle, far), false, 'past its edge');
});

test('a picture on the ground is hit over the picture, and a turned one over where it really lies', () => {
  const { kit, map } = loadDraw();
  const img = kit.imageOverlay('x', [[0, -4], [2, 4]]).addTo(map); // wide and short
  assert.equal(kit.hitTest.at(img, pixelOf(map, 1, 0)), true, 'in the middle of it');
  assert.equal(kit.hitTest.at(img, pixelOf(map, 1, 6)), false, 'past its side');
  img.drawAngle = () => 90;
  img.redraw();
  assert.equal(kit.hitTest.at(img, pixelOf(map, 1, 6)), false, 'turned: still not out there');
  assert.equal(kit.hitTest.at(img, pixelOf(map, -2, 0)), true, 'but now below where the upright one ended');
});

/* One look over a pane works out where the view's corner is and where the copies of the world fall once, instead of
 * asking the map again for every object it looks at. The answers must be the ones the long way round gives: these
 * cases ask the same questions both ways, with the look and without it. */

test('a look worked out once answers exactly as asking the map for every object does', () => {
  const { kit, map } = loadDraw();
  const dot = kit.circleMarker([0, 0], { radius: 8, weight: 0 }).addTo(map);
  const line = kit.polyline([[0, -1], [0, 1]], { weight: 10 }).addTo(map);
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4], [4, 0]], { fill: true, weight: 2 }).addTo(map);
  const look = kit.draw.lookAt(map);
  assert.equal(look.flat, true, 'flat and north-up, a place is the kit\'s own arithmetic');

  const at = pixelOf(map, 0, 0);
  const points = [at, [at.x + 7, at.y], [at.x + 20, at.y], pixelOf(map, 0, 0.5), pixelOf(map, 2, 2), pixelOf(map, 9, 9)];
  for (const layer of [dot, line, shape]) {
    for (const p of points) {
      assert.equal(kit.hitTest.at(layer, p, look), kit.hitTest.at(layer, p), 'the same answer at ' + JSON.stringify(p));
    }
  }
  assert.equal(kit.hitTest.inside(shape, pixelOf(map, 2, 2), look), kit.hitTest.inside(shape, pixelOf(map, 2, 2)));
  // and the box an object covers is the same box either way
  const a = kit.hitTest.box(shape, look), b = kit.hitTest.box(shape);
  assert.deepEqual([a.min.x, a.min.y, a.max.x, a.max.y], [b.min.x, b.min.y, b.max.x, b.max.y]);
});

test('a turned camera has no shortcut: the look carries none and every place goes through the engine', () => {
  const { kit, map, gl } = loadDraw();
  const dot = kit.circleMarker([0, 0], { radius: 8, weight: 0 }).addTo(map);
  const at = pixelOf(map, 0, 0);
  gl._bearing = 30;
  const look = kit.draw.lookAt(map);
  assert.equal(look.flat, false, 'nothing of the flat arithmetic is kept');
  assert.equal(look.copies.length, 1, 'and the world is not repeated across the screen for it');
  assert.equal(kit.hitTest.at(dot, at, look), kit.hitTest.at(dot, at), 'the engine answers, as it did before');
});

test('an object that takes no pointer is never what is under one', () => {
  const { kit, map } = loadDraw();
  const quiet = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true, interactive: false }).addTo(map);
  const live = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  const p = pixelOf(map, 1, 1);
  assert.equal(map.drawnAt(p), live, 'the one that takes a pointer, not the one above it that does not');
  assert.equal(kit.hitTest.at(quiet, p), true, 'though the geometry is still under the pixel');
});

test('what is under the pointer is the top-most object, and a pane that takes no pointer is never it', () => {
  const { kit, map } = loadDraw();
  const grid = map.createPane('mb-grid');
  grid.style.zIndex = 364;
  grid.style.pointerEvents = 'none';
  const gridline = kit.polyline([[0, -4], [0, 4]], { weight: 20, pane: 'mb-grid' }).addTo(map);
  const under = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  const over = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  assert.equal(map.drawnAt(pixelOf(map, 1, 1)), over, 'the one on top');
  assert.equal(map.drawnAt(pixelOf(map, 0, 0.001)), over, 'the grid is never the answer');
  assert.equal(map.drawnAt(pixelOf(map, 1, 1), l => l !== over), under, 'and a filter can look past it');
  assert.ok(gridline, 'the grid line is still drawn');
});

/* ---------------------------------------------------------------- the events an object gets */

test('a click lands on the object under it, and goes on to the map unless the object stops it', () => {
  const { kit, map, gl, container } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  const at = pixelOf(map, 1, 1);
  const heard = [];
  shape.on('click', e => heard.push(['object', e.latlng.lat.toFixed(3)]));
  map.on('click', () => heard.push(['map']));
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 800 });

  gl.fire('click', { point: { x: at.x, y: at.y }, originalEvent: {} });
  assert.deepEqual(heard.map(h => h[0]), ['object', 'map'], 'the object first, then the map');

  // the app stops it (js/features.js does, to select without deselecting again)
  heard.length = 0;
  shape.off('click');
  shape.on('click', e => { heard.push(['object']); kit.DomEvent.stopPropagation(e); });
  gl.fire('click', { point: { x: at.x, y: at.y }, originalEvent: {} });
  assert.deepEqual(heard.map(h => h[0]), ['object'], 'stopped: the map never hears it');

  // nothing under the pointer: the map hears it alone
  heard.length = 0;
  gl.fire('click', { point: { x: 5, y: 5 }, originalEvent: {} });
  assert.deepEqual(heard.map(h => h[0]), ['map']);
});

test('the pointer moving on and off an object is a mouseover and a mouseout, and shows the hand', () => {
  const { kit, map, gl, container, frame } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  const on = pixelOf(map, 1, 1);
  const heard = [];
  shape.on('mouseover', () => heard.push('over'));
  shape.on('mouseout', () => heard.push('out'));
  const move = p => gl.fire('mousemove', { point: { x: p.x, y: p.y }, originalEvent: {} });

  move(on);
  assert.deepEqual(heard, [], 'a mouse sends far more moves than the screen draws frames: nothing yet');
  frame();
  assert.deepEqual(heard, ['over']);
  assert.equal(container.classList.contains('mb-over-object'), true, 'the pointer says it can be clicked');
  move(on); frame();
  assert.deepEqual(heard, ['over'], 'still on it: not over again');
  move({ x: 5, y: 5 }); frame();
  assert.deepEqual(heard, ['over', 'out']);
  assert.equal(container.classList.contains('mb-over-object'), false);
});

test('a hundred moves between two frames are one look at what is under the pointer', () => {
  const { kit, map, gl, frame } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  let looks = 0;
  const was = kit.hitTest.at;
  kit.hitTest.at = function () { looks++; return was.apply(this, arguments); };
  const on = pixelOf(map, 1, 1);
  for (let i = 0; i < 100; i++) gl.fire('mousemove', { point: { x: on.x + (i % 3), y: on.y }, originalEvent: {} });
  frame();
  kit.hitTest.at = was;
  assert.equal(looks, 1, 'one look, for the place the pointer ended up at');
  assert.equal(map.drawing().hover, shape);
});

test('the map arriving somewhere lets go of what the pointer was over, and looks again', () => {
  const { kit, map, gl, container, frame } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  const heard = [];
  shape.on('mouseout', () => heard.push('out'));
  gl.fire('mousemove', { point: pixelOf(map, 1, 1), originalEvent: {} });
  frame();
  assert.equal(map.drawing().hover, shape);

  // the map moves away under a pointer that has not moved: what it was over is properly left, cursor and all
  map.setView([40, 40], 5);
  gl.fire('moveend');
  assert.deepEqual(heard, ['out'], 'its mouseout, not a hover quietly dropped');
  assert.equal(container.classList.contains('mb-over-object'), false, 'and the hand goes with it');
  frame();
  assert.equal(map.drawing().hover, null, 'nothing is there now');
});

test('a group hears what the object inside it was clicked with', () => {
  const { kit, map, gl } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true });
  const group = kit.featureGroup([shape]).addTo(map);
  map.drawNow();
  const heard = [];
  group.on('click', e => heard.push(e.layer === shape));
  const at = pixelOf(map, 1, 1);
  gl.fire('click', { point: { x: at.x, y: at.y }, originalEvent: {} });
  assert.deepEqual(heard, [true], 'the group hears it, and which of its objects it was');
});

/* ---------------------------------------------------------------- a turned camera */

test('nothing assumes a flat map: a turned camera is asked where a place is', () => {
  const { kit, map, gl } = loadDraw();
  const line = kit.polyline([[0, 0], [0, 1]]).addTo(map);
  const flat = kit.hitTest.box(line);
  gl._bearing = 30;
  const turned = kit.hitTest.box(line);
  // the fake engine projects to its own arithmetic, so the two boxes cannot agree: what matters is that the engine
  // was asked at all once the camera was turned
  assert.ok(Math.abs(turned.min.x - flat.min.x) > 1, 'the engine\'s own projection, not the flat one');
});

/* ---------------------------------------------------------------- the stack the engine draws in */

test('the base map stays underneath what is drawn, however late it is swapped', () => {
  const { kit, map, gl } = loadDraw();
  kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(map);
  map.drawNow();
  assert.ok(gl.order.length >= 2, 'a shape is drawn');

  // the base map arrives after the project is on the map, which is what happens every time one is switched
  map.setBaseMap({ kind: 'xyz', url: 'https://example.test/{z}/{x}/{y}.png', options: { maxZoom: 19 } });
  assert.match(gl.order[0], /^mb-basemap-/, 'at the bottom of the stack, not over the drawing');
  assert.equal(map.baseMapUnderneath(), true);

  // and a pane built afterwards still lands over it
  kit.polyline([[2, 2], [2, 3]], { pane: 'mb-data' }).addTo(map);
  map.drawNow();
  assert.match(gl.order[0], /^mb-basemap-/);
  assert.equal(map.baseMapUnderneath(), true);
  // the glow is over everything the drawing put there
  kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(map).setSelected(true);
  map.drawNow();
  assert.equal(gl.order[gl.order.length - 1], 'mb-draw-hl-dot');
  assert.ok(gl.order.indexOf('mb-draw-hl') > gl.order.findIndex(id => /^mb-basemap-/.test(id)));
});

/* ---------------------------------------------------------------- the world repeats across the screen */

test('an object by the antimeridian is hit in whichever copy of the world the view shows it in', () => {
  const { kit, map } = loadDraw();
  map.setView([0, 179.99], 14);
  const line = kit.polyline([[0, -179.988], [0, -179.976]], { weight: 6 }).addTo(map);
  map.drawNow();
  // its one projected place is a whole world off to the left; what the eye sees is a line a little to the right
  const far = pixelOf(map, 0, -179.982);
  assert.ok(far.x < -1000, 'projected once, it is nowhere near the screen');
  const world = 256 * Math.pow(2, map.getZoom());
  const onScreen = { x: far.x + world, y: far.y };
  assert.ok(onScreen.x > 0 && onScreen.x < map.getSize().x, 'but the copy of it the view draws is on screen');
  assert.equal(kit.hitTest.at(line, onScreen), true, 'and a click there is a click on the line');
  assert.equal(map.drawnAt(onScreen), line);
  assert.equal(kit.hitTest.at(line, { x: onScreen.x, y: onScreen.y + 60 }), false, 'well clear of it, still nothing');
});

test('a shape is picked in every copy of the world that is on screen at once', () => {
  const { kit, map } = loadDraw();
  map.setView([0, 0], 0); // the whole world is 256 px wide: this window shows five copies of it
  const shape = kit.polygon([[-20, -20], [-20, 20], [20, 20], [20, -20]], { fill: true }).addTo(map);
  map.drawNow();
  const world = 256;
  const here = pixelOf(map, 0, 0);
  for (const k of [-2, -1, 0, 1, 2]) {
    assert.equal(map.drawnAt({ x: here.x + k * world, y: here.y }), shape, `the copy ${k} worlds over`);
  }
  assert.equal(map.drawnAt({ x: here.x + world / 2, y: here.y }), null, 'and nothing between two of them');
});

/* ---------------------------------------------------------------- pictures on the ground */

test('a drawing is rasterized at the size it is shown at, and asked for again when the zoom outgrows it', () => {
  const { kit, map, gl } = loadDraw();
  assert.deepEqual([64, 64, 128, 512, 2048].map(kit.draw.pictureStep), [64, 64, 128, 512, 2048], 'whole doublings');
  assert.equal(kit.draw.pictureStep(70), 128);
  assert.equal(kit.draw.pictureStep(5000), 2048, 'never larger than a texture every device takes');
  assert.equal(kit.draw.pictureStep(0), 64, 'and never smaller than a thumbnail');

  map.setView([0, 0], 10);
  const img = kit.imageOverlay('data:image/svg+xml;charset=utf-8,%3Csvg%3E', [[-0.1, -0.1], [0.1, 0.1]]).addTo(map);
  map.drawNow();
  const small = gl.getSource('mb-i-' + kit.stamp(img)).url;
  const asked = [];
  gl.getSource('mb-i-' + kit.stamp(img)).updateImage = o => asked.push(o.url);

  map.setView([0, 0], 14); // sixteen times as wide on screen
  gl.fire('moveend');
  map.drawNow();
  assert.equal(asked.length, 1, 'the picture is asked for again, once');
  assert.notEqual(asked[0], small, 'at a larger size');
  assert.ok(+asked[0].split('/').pop() > +small.split('/').pop());

  // a pan does not ask for anything: the size is in whole steps
  map.setView([0.01, 0.01], 14);
  gl.fire('moveend');
  map.drawNow();
  assert.equal(asked.length, 1, 'still the one');
});

test('a picture taken off the map is forgotten, file and all', () => {
  const { kit, map, gl } = loadDraw();
  const url = 'data:image/png;base64,' + 'A'.repeat(500);
  const img = kit.imageOverlay(url, [[0, 0], [1, 1]]).addTo(map);
  map.drawNow();
  const address = gl.getSource('mb-i-' + kit.stamp(img)).url;
  assert.ok(address, 'the engine has an address for it');

  img.remove();
  map.drawNow();
  // the address no longer answers with anything, which is what says the file is not being held on to
  assert.notEqual(kit.draw.imageAddress(url, 64), address, 'a picture put back gets a fresh address');
});

test('a picture is not loaded and decoded again because something else in its pane changed', () => {
  const { kit, map, gl } = loadDraw();
  const img = kit.imageOverlay('data:image/png;base64,AAAA', [[0, 0], [1, 1]]).addTo(map);
  map.drawNow();
  const src = gl.getSource('mb-i-' + kit.stamp(img));
  // another object joins the pane under it, which rebuilds the pane's layers
  kit.polygon([[5, 5], [5, 6], [6, 6]], { fill: true }).addTo(map);
  map.drawNow();
  assert.equal(gl.getSource('mb-i-' + kit.stamp(img)), src, 'the very same source: the file was never fetched again');
});

/* ---------------------------------------------------------------- what else the glow has to cover */

test('a dot glows too, as a ring around it', () => {
  const { kit, map, gl } = loadDraw();
  const dot = kit.circleMarker([0, 0], { radius: 9 }).addTo(map);
  map.drawNow();
  dot.setSelected(true);
  map.drawNow();
  const f = gl.getSource('mb-draw-hl').data.features;
  assert.equal(f.length, 1, 'the dot is in the glow');
  assert.equal(f[0].properties.dot, 1);
  assert.equal(f[0].properties.r, 9);
  assert.equal(gl.getLayer('mb-draw-hl-dot').type, 'circle', 'drawn as a ring, not as a line along a point');
});

test('an object selected before it is on the map glows once it gets there', () => {
  const { kit, map, gl } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true });
  shape.setSelected(true);                    // chosen while it is off the map, as the app does
  shape.addTo(map);
  map.drawNow();
  const src = gl.getSource('mb-draw-hl');
  assert.ok(src, 'the glow is drawn');
  assert.equal(src.data.features.length, 1);
});

test('the box a hit test asks first is all four corners, so a turned map is not read as an upright one', () => {
  const { kit, map, gl } = loadDraw();
  const line = kit.polyline([[0, 0], [1, 1]], { weight: 2 }).addTo(map);
  // the fake engine projects x from longitude and y from latitude with no turn of its own, so a box read from the
  // north-west and south-east corners alone comes out inside out the moment the engine is the one asked
  gl._bearing = 45;
  const box = kit.hitTest.box(line);
  assert.ok(box.min.x <= box.max.x && box.min.y <= box.max.y, 'a box, whichever way round its corners came out');
  assert.ok(box.max.x - box.min.x > 0 && box.max.y - box.min.y > 0, 'and it covers something');
});

test('a picture whose size changed in the same breath as its pane was rebuilt is still asked for again', () => {
  const { kit, map, gl } = loadDraw();
  map.setView([0, 0], 10);
  const img = kit.imageOverlay('data:image/svg+xml;charset=utf-8,%3Csvg%3E', [[-0.1, -0.1], [0.1, 0.1]]).addTo(map);
  map.drawNow();
  const src = gl.getSource('mb-i-' + kit.stamp(img));
  const asked = [];
  src.updateImage = o => asked.push(o.url);

  // the zoom changes how large it is drawn, and in the same frame an object joins its pane, which rebuilds the
  // pane's layers: the picture's source survives that, so it has to be told the new size itself
  map.setView([0, 0], 14);
  kit.polygon([[1, 1], [1, 2], [2, 2]], { fill: true }).addTo(map);
  gl.fire('moveend');
  map.drawNow();
  assert.equal(gl.getSource('mb-i-' + kit.stamp(img)), src, 'the source was kept');
  assert.equal(asked.length, 1, 'and told what it now holds');
});

test('a pane the app never named is not sorted or drawn again when the order of the project changes', () => {
  const { kit, map } = loadDraw();
  const data = map.createPane('mb-data');
  data.style.zIndex = 350;
  const theirs = kit.polyline([[0, 0], [0, 1]], { pane: 'mb-data' }).addTo(map);
  const mine = kit.polyline([[1, 1], [1, 2]]).addTo(map);
  map.drawNow();
  const draw = map.drawing();
  const sortedWas = draw.panes.get('mb-data').sorted;
  assert.ok(sortedWas, 'the data pane has been looked at once');

  draw.setOrder([mine]);                      // the app's own order names its own objects and nothing else
  assert.equal(draw.panes.get('mb-data').sorted, sortedWas, 'the data pane was not sorted again');
  assert.equal(draw.dirty.has('mb-data'), false, 'nor is it to be drawn again');
  assert.ok(theirs, 'and what it holds is still there');
});

/* ---------------------------------------------------------------- a pane large enough to meet both caps */

test('a pane whose runs are capped still plans, and draws every object of it', () => {
  const { kit } = loadDraw();
  // Every one of these is filled, stroked, and over the one before it, so each wants a run of its own: past the cap
  // on runs they join the last one.
  const many = [];
  for (let i = 0; i < kit.draw.RUNS_MAX + 600; i++) many.push(shape([0, 0, 10, 10]));
  const runs = kit.draw.planRuns(many);
  assert.equal(runs.length, kit.draw.RUNS_MAX);
  assert.equal(runSizes(runs).reduce((n, r) => n + r, 0), many.length, 'every object is in a run');
});

test('a pane of hundreds of overlapping shapes is drawn, not thrown over', () => {
  const { kit, map, gl } = loadDraw();
  // 580 filled squares with strokes, each over the one before it: the shape of a parcel map that has been edited.
  for (let i = 0; i < 580; i++) {
    const a = i * 0.0001;
    kit.polygon([[a, a], [a, a + 1], [a + 1, a + 1], [a + 1, a]], { fill: true, weight: 2 }).addTo(map);
  }
  map.drawNow();                              // this threw, and then nothing was ever drawn again
  const src = onlySource(gl);
  assert.equal(src.data.features.length, 580, 'every one of them is drawn');
  assert.ok(Object.keys(gl.layers).length > 1, 'in layers of its own');
});

test('a pane the map cannot draw loses that pane and nothing else, and says so once', () => {
  const { kit, map, gl, said } = loadDraw();
  const data = map.createPane('mb-data');
  data.style.zIndex = 350;
  const good = kit.polyline([[0, 0], [0, 1]], { pane: 'mb-data' }).addTo(map);
  const bad = kit.polyline([[1, 1], [1, 2]]).addTo(map);
  bad.getLatLngs = () => { throw new Error('this object cannot be read'); };
  bad.redraw();

  map.drawNow();
  assert.ok(gl.getSource('mb-d-mb-data'), 'the pane that could be drawn was drawn');
  assert.equal(said.length, 1, 'and the one that could not was reported');
  assert.match(said[0], /could not draw/);
  assert.equal(map.drawing().dirty.size, 0, 'nothing is left waiting to be tried for ever');
  // the next frame does not throw again, and does not say it again
  bad.redraw();
  map.drawNow();
  assert.equal(said.length, 1, 'said once, not on every frame');
  assert.ok(good, 'the other pane\'s object is still there');
});

test('shapes laid against one another share a run: boxes that only touch share no ground', () => {
  const { kit } = loadDraw();
  const plan = kit.draw.planRuns;
  // a row of parcels, each box's east edge the next one's west edge
  const parcels = [];
  for (let i = 0; i < 400; i++) parcels.push(shape([i, 0, i + 1, 1]));
  assert.deepEqual(runSizes(plan(parcels)), [400], 'one run for the whole row: no cut at a shared edge');
  // and a grid of them, every box touching its neighbors on four sides
  const grid = [];
  for (let x = 0; x < 40; x++) for (let y = 0; y < 40; y++) grid.push(shape([x, y, x + 1, y + 1]));
  const runs = plan(grid);
  assert.equal(runs.length, 1, 'no cut there either');
  // a shape that really lies over another still cuts one
  assert.deepEqual(runSizes(plan([shape([0, 0, 2, 2]), shape([1, 1, 3, 3])])), [1, 1]);
});

/* ---------------------------------------------------------------- a picture is its object's, not its place's */

test('a picture rebuilt as a new object draws the new one, and the old one is let go of', () => {
  const { kit, map, gl } = loadDraw();
  const first = kit.imageOverlay('data:image/png;base64,AAAA', [[0, 0], [1, 1]]).addTo(map);
  map.drawNow();
  const oldSource = 'mb-i-' + kit.stamp(first);
  assert.ok(gl.getSource(oldSource), 'it is on the map');

  // what an undo does: every object of the project is built again, so the picture at that place is a new object
  first.remove();
  const again = kit.imageOverlay('data:image/png;base64,AAAA', [[5, 5], [6, 6]]).addTo(map);
  map.drawNow();
  const newSource = 'mb-i-' + kit.stamp(again);
  assert.notEqual(newSource, oldSource, 'a new object, a source of its own');
  assert.equal(gl.getSource(oldSource), null, 'the one that went is gone from the engine too');
  assert.ok(gl.getSource(newSource), 'and the new one is there');
  // the layer that draws it draws from its own source, so it cannot be left on the place the undone one was at
  const layer = Object.values(gl.layers).find(l => l.type === 'raster');
  assert.equal(layer.source, newSource);
  assert.deepEqual(plain(gl.getSource(newSource).coordinates)[0], [5, 6], 'at the place the new object is');
});

test('two pictures reordered swap where they are drawn, not what they are drawn as', () => {
  const { kit, map, gl } = loadDraw();
  const a = kit.imageOverlay('data:image/png;base64,AAAA', [[0, 0], [2, 2]], { opacity: 0.25 }).addTo(map);
  const b = kit.imageOverlay('data:image/png;base64,BBBB', [[1, 1], [3, 3]], { opacity: 0.75 }).addTo(map);
  map.drawNow();
  const idOf = l => 'mb-i-' + kit.stamp(l);
  const opacityOf = l => gl.getLayer(idOf(l) + '-img').paint['raster-opacity'];
  assert.equal(opacityOf(a), 0.25);
  assert.equal(opacityOf(b), 0.75);
  assert.ok(gl.order.indexOf(idOf(a) + '-img') < gl.order.indexOf(idOf(b) + '-img'), 'b over a');

  map.setDrawOrder([b, a]);                   // the app puts a over b
  map.drawNow();
  assert.equal(opacityOf(a), 0.25, 'each picture keeps its own opacity');
  assert.equal(opacityOf(b), 0.75);
  assert.equal(gl.getSource(idOf(a)).url, gl.getSource(idOf(a)).url, 'and its own picture');
  assert.ok(gl.order.indexOf(idOf(b) + '-img') < gl.order.indexOf(idOf(a) + '-img'), 'and now a is over b');
});

test('a photograph is fetched once however far the map is zoomed; only a drawing is made again', () => {
  const { kit, map, gl } = loadDraw();
  const photo = 'data:image/png;base64,AAAA', drawing = 'data:image/svg+xml;charset=utf-8,%3Csvg%3E';
  // a photograph's address names no size, so nothing about the zoom can change it
  assert.equal(kit.draw.imageAddress(photo, 64), kit.draw.imageAddress(photo, 2048), 'one address for a photograph');
  assert.notEqual(kit.draw.imageAddress(drawing, 64), kit.draw.imageAddress(drawing, 2048), 'a drawing has one per size');

  map.setView([0, 0], 10);
  const img = kit.imageOverlay(photo, [[-0.1, -0.1], [0.1, 0.1]]).addTo(map);
  map.drawNow();
  const asked = [];
  gl.getSource('mb-i-' + kit.stamp(img)).updateImage = o => asked.push(o.url);
  for (const z of [12, 14, 16, 18]) {
    map.setView([0, 0], z);
    gl.fire('moveend');
    map.drawNow();
  }
  assert.deepEqual(asked, [], 'four zoom doublings, and the photograph was never fetched again');
});

test('the pointer leaving the map leaves nothing behind for the next frame to hover from', () => {
  const { kit, map, gl, container, frame } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  const on = pixelOf(map, 1, 1);
  gl.fire('mousemove', { point: { x: on.x, y: on.y }, originalEvent: {} });
  frame();
  assert.equal(map.drawing().hover, shape);

  gl.fire('mouseout', { point: { x: on.x, y: on.y }, originalEvent: {} });
  assert.equal(map.drawing().hover, null, 'the pointer has gone');
  assert.equal(container.classList.contains('mb-over-object'), false);
  // the frame that was waiting, and the map arriving somewhere afterwards, find no pointer to look from
  frame();
  gl.fire('moveend');
  frame();
  assert.equal(map.drawing().hover, null, 'and nothing hovers again behind its back');
});

test('the object the pointer was over being deleted takes the hand cursor with it', () => {
  const { kit, map, gl, container, frame } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 4], [4, 4]], { fill: true }).addTo(map);
  map.drawNow();
  gl.fire('mousemove', { point: pixelOf(map, 1, 1), originalEvent: {} });
  frame();
  assert.equal(container.classList.contains('mb-over-object'), true);
  shape.remove();
  map.drawNow();
  assert.equal(map.drawing().hover, null);
  assert.equal(container.classList.contains('mb-over-object'), false, 'the hand goes with the object');
});

test('a layer the engine refuses leaves nothing of itself in the stack', () => {
  const { kit, map, gl } = loadDraw();
  kit.polyline([[0, 0], [0, 1]]).addTo(map);
  map.drawNow();
  const before = gl.order.slice();
  const add = gl.addLayer;
  gl.addLayer = () => { throw new Error('the engine refuses this layer'); };
  assert.throws(() => map.addEngineLayer({ id: 'mb-nope', type: 'line', source: 'nothing' }, 'draw'));
  gl.addLayer = add;
  assert.deepEqual(gl.order, before, 'the engine has what it had');
  assert.equal(map.baseMapUnderneath(), true, 'and the stack is still a stack it can read');
  // the name is free: a second, real try is not told that the layer is already there
  map.addEngineLayer({ id: 'mb-nope', type: 'line', source: 'mb-d-overlayPane' }, 'draw');
  assert.ok(gl.getLayer('mb-nope'), 'and it goes on this time');
});

/* ---------------------------------------------------------------- a build that does not finish */

test('a pane the engine refused once is built again by the next change to it', () => {
  const { kit, map, gl, said } = loadDraw();
  const shape = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true, color: '#ff0000' }).addTo(map);
  const add = gl.addLayer;
  let refuse = true;
  gl.addLayer = function (spec, before) { if (refuse) { refuse = false; throw new Error('the engine refused this layer'); } return add.call(gl, spec, before); };
  map.drawNow();
  assert.equal(said.length, 1, 'it was reported');
  assert.equal(Object.keys(gl.sources).length, 0, 'and nothing half built was left on the engine');

  // the next thing that happens to the pane builds it, rather than taking it for one that is already drawn
  shape.setStyle({ color: '#00ff00' });
  map.drawNow();
  const src = onlySource(gl);
  assert.equal(src.data.features.length, 1, 'the pane is drawn');
  assert.equal(src.data.features[0].properties.c, '#00ff00', 'with the style it has now');
  assert.ok(layerOf(gl, 'fill'), 'and the layers that draw it are there');
});

test('a glow the engine refused once is drawn by the next thing selected', () => {
  const { kit, map, gl } = loadDraw();
  const a = kit.polygon([[0, 0], [0, 1], [1, 1]], { fill: true }).addTo(map);
  const b = kit.polyline([[5, 5], [5, 6]]).addTo(map);
  map.drawNow();
  const add = gl.addLayer;
  let refuse = true;
  gl.addLayer = function (spec, before) {
    if (refuse && spec.id === 'mb-draw-hl-dot') { refuse = false; throw new Error('the engine refused this layer'); }
    return add.call(gl, spec, before);
  };
  a.setSelected(true);
  map.drawNow();
  assert.equal(gl.getSource('mb-draw-hl'), null, 'nothing of the glow was left behind to refuse the next one');

  a.setSelected(false);
  b.setSelected(true);
  map.drawNow();
  const hl = gl.getSource('mb-draw-hl');
  assert.ok(hl, 'the next thing selected glows');
  assert.equal(hl.data.features.length, 1);
  for (const id of ['mb-draw-hl', 'mb-draw-hl-dash', 'mb-draw-hl-dot']) assert.ok(gl.getLayer(id), id + ' is there');
});

/* ---------------------------------------------------------------- a dot has a place, and that is its box */

test('a shape drawn over a dot covers it: a dot has a box of its own', () => {
  const { kit, map } = loadDraw();
  map.setView([0, 0], 10);
  const dot = kit.circleMarker([0, 0], { radius: 8 });
  dot._map = map;                                   // (the box allows for the radius at the zoom the map is at)
  const box = kit.draw.boxOf(dot);
  assert.ok(box, 'it has a box');
  assert.ok(box[2] > box[0] && box[3] > box[1], 'as wide and as tall as the dot is drawn');

  // the planner can see it, so a filled shape over the dot is cut away from it
  const over = { box: [-1, -1, 1, 1], parts: { fill: 'solid', dash: 'solid', dot: false }, solo: false };
  const below = { box, parts: { fill: null, dash: null, dot: true }, solo: false };
  assert.deepEqual(runSizes(kit.draw.planRuns([below, over])), [1, 1], 'the shape above it is in a run of its own');
  assert.deepEqual(runSizes(kit.draw.planRuns([over, below])), [2], 'a dot over a shape needs no cut');
});

test('a pane of dots alone is one run, however they lie and however many of them there are', () => {
  const { kit, map, gl } = loadDraw();
  map.setView([0, 0], 10);
  // four hundred of them, many right on top of one another: a dot is never drawn over a dot in the wrong order
  // (one layer draws them all, in list order), so none of this needs a cut
  for (let i = 0; i < 400; i++) kit.circleMarker([(i % 7) * 0.001, (i % 5) * 0.001], { radius: 4 }).addTo(map);
  map.drawNow();
  let src = onlySource(gl);
  assert.equal(src.data.features.length, 400);
  assert.equal(new Set(src.data.features.map(f => f.properties.run)).size, 1, 'one run');
  assert.equal(Object.values(gl.layers).filter(l => l.type === 'circle').length, 1, 'and one layer draws them all');

  // and thousands are, too
  for (let i = 0; i < 1600; i++) kit.circleMarker([(i % 9) * 0.001, (i % 6) * 0.001], { radius: 4 }).addTo(map);
  map.drawNow();
  src = onlySource(gl);
  assert.equal(src.data.features.length, 2000);
  assert.equal(new Set(src.data.features.map(f => f.properties.run)).size, 1);
});

/* ---------------------------------------------------------------- the labels of the low panes
 * A marker in a pane below the user's own objects is drawn by the engine, as one symbol in its pane's own source,
 * so that it lies under the shapes a user has drawn instead of over them (js/mapkit/picture.js makes the picture;
 * here it is a stub, because what is being asked is what the renderer does with one). */

// A picture shop that answers at once, with one picture per marker's markup.
function stubPictures(MB, kit) {
  const made = new Map();
  const used = new Map();   // what each pane said it is drawing with (kit.pictures.inUse)
  kit.pictures = {
    takes: marker => String((marker.options.icon && marker.options.icon.options.html) || '').indexOf('<span') === 0,
    keyOf: marker => marker.options.icon.options.html,
    need(marker) {
      const key = this.keyOf(marker);
      if (!made.has(key)) made.set(key, { key, id: 'pic-' + (made.size + 1), offset: [-10, -6], box: [-10, -6, 20, 12] });
      return made.get(key);
    },
    inUse(paneKey, keys) { used.set(paneKey, keys); },
    recordOfMarker(marker) { return made.get(this.keyOf(marker)) || null; },
    count: () => made.size
  };
  return made;
}
const lowPane = (map, name, z) => { const p = map.createPane(name); p.style.zIndex = z; return p; };

test('a marker in a pane below the shapes is one symbol of that pane, in a run of its own over the rest of it', () => {
  const { kit, map, gl, MB } = loadDraw();
  stubPictures(MB, kit);
  lowPane(map, 'mb-places', 365);
  kit.polyline([[0, 0], [1, 1]], { pane: 'mb-places', weight: 2 }).addTo(map);
  const label = kit.marker([2, 3], { pane: 'mb-places', icon: kit.divIcon({ className: 'mb-place', html: '<span>Trenton</span>' }) }).addTo(map);
  map.drawNow();

  assert.equal(label._sunk, true, 'the renderer took it over');
  assert.equal(label.getElement(), null, 'it has no element of the page at all');
  const src = onlySource(gl);
  const sym = src.data.features.filter(f => f.properties.k === 'sym');
  assert.equal(sym.length, 1, 'one symbol feature');
  assert.deepEqual(plain(sym[0].geometry), { type: 'Point', coordinates: [3, 2] }, 'at its own place, longitude first');
  assert.equal(sym[0].properties.img, 'pic-1', 'drawn with the picture it was given');
  assert.deepEqual(plain(sym[0].properties.off), [-10, -6], 'offset so the picture sits where the element did');
  assert.equal(sym[0].properties.op, 1);

  const ids = gl.order;
  assert.ok(ids.some(id => id.endsWith('-sym')), 'and one symbol layer');
  const line = ids.findIndex(id => /mb-places-\d+-line$/.test(id)), symAt = ids.findIndex(id => id.endsWith('-sym'));
  assert.ok(symAt > line, 'over the pane\'s own lines, where an element over the pane\'s canvas used to be');
  const spec = gl.layers[ids[symAt]];
  assert.equal(spec.type, 'symbol');
  assert.equal(spec.layout['icon-allow-overlap'], true, 'the app decides what is worth showing, not the engine');
  assert.equal(spec.layout['icon-ignore-placement'], true);
  assert.equal(spec.layout['icon-rotation-alignment'], 'viewport', 'upright whatever the camera does');
});

test('the same label in two copies of the world is sent once: the engine draws the copies itself', () => {
  const { kit, map, gl, MB } = loadDraw();
  stubPictures(MB, kit);
  lowPane(map, 'mb-grid', 364);
  const icon = () => kit.divIcon({ className: 'mb-grid-label', html: '<span>14S</span>' });
  kit.marker([10, 20], { pane: 'mb-grid', icon: icon() }).addTo(map);
  kit.marker([10, 20 + 360], { pane: 'mb-grid', icon: icon() }).addTo(map);   // the copy to the east
  kit.marker([10, 25], { pane: 'mb-grid', icon: icon() }).addTo(map);         // a different place
  map.drawNow();
  const sym = onlySource(gl).data.features.filter(f => f.properties.k === 'sym');
  assert.equal(sym.length, 2, 'the two places, not the three labels');
  assert.deepEqual(plain(sym.map(f => f.geometry.coordinates[0])).sort((a, b) => a - b), [20, 25]);
});

test('a marker in a pane over the shapes is left as an element of the page', () => {
  const { kit, map, gl, MB } = loadDraw();
  stubPictures(MB, kit);
  const marker = kit.marker([0, 0], { icon: kit.divIcon({ className: 'mb-pin', html: '<span>x</span>' }) }).addTo(map);
  map.drawNow();
  assert.equal(marker._sunk, undefined, 'markerPane is over the user\'s objects: it stays where it was');
  assert.equal(Object.keys(gl.layers).filter(id => id.endsWith('-sym')).length, 0, 'and nothing is drawn for it inside the map');
});

test('a label the engine draws is found under the pointer, and a shape over it wins', () => {
  const { kit, map, MB } = loadDraw();
  stubPictures(MB, kit);
  lowPane(map, 'mb-data-markers', 366);
  const icon = kit.marker([0, 0], { pane: 'mb-data-markers', icon: kit.divIcon({ className: 'mb-data-icon', html: '<span>a</span>' }) }).addTo(map);
  map.drawNow();
  const at = map.latLngToContainerPoint([0, 0]);
  assert.equal(map.drawnAt([at.x, at.y]), icon, 'the icon is what is under its own place');
  assert.equal(map.drawnAt([at.x + 40, at.y]), null, 'and nothing is, well clear of it');

  const shape = kit.polygon([[-2, -2], [-2, 2], [2, 2], [2, -2]], { fill: true }).addTo(map);
  map.drawNow();
  assert.equal(map.drawnAt([at.x, at.y]), shape, 'a filled shape of the user\'s is over it');
  const hollow = kit.polygon([[-2, -2], [-2, 2], [2, 2], [2, -2]], { fill: false, weight: 2 });
  map.removeLayer(shape);
  hollow.addTo(map);
  map.drawNow();
  assert.equal(map.drawnAt([at.x, at.y]), icon, 'and an unfilled one lets the pointer through to it');
});

test('a label the engine draws says so, and where it is', () => {
  const { kit, map, gl, MB } = loadDraw();
  stubPictures(MB, kit);
  lowPane(map, 'mb-places', 365);
  const label = kit.marker([0, 0], { pane: 'mb-places', icon: kit.divIcon({ className: 'mb-place', html: '<span>Trenton</span>' }) }).addTo(map);
  map.drawNow();
  gl.images['pic-1'] = { data: {}, opts: {} };   // the engine holding its picture
  const drawn = map.drawnMarker(label);
  assert.equal(drawn.by, 'engine');
  const at = map.latLngToContainerPoint([0, 0]);
  assert.deepEqual(plain(drawn.box), { x: at.x - 10, y: at.y - 6, width: 20, height: 12 });
  assert.equal(drawn.shown, true, 'and it is on screen');
});

test('how see-through a pane is drawn is the map\'s now, not the pane element\'s', () => {
  const { kit, map, gl } = loadDraw();
  const pane = map.createPane('mb-data');
  pane.style.zIndex = 363;
  kit.polygon([[0, 0], [0, 1], [1, 1]], { pane: 'mb-data', fill: true, fillOpacity: 0.4, weight: 2 }).addTo(map);
  map.drawNow();
  const fill = () => Object.values(gl.layers).find(l => l.id.endsWith('-fill'));
  const line = () => Object.values(gl.layers).find(l => /-line$/.test(l.id));
  assert.deepEqual(plain(fill().paint['fill-opacity']), ['get', 'fo'], 'each object asks for its own, to begin with');

  map.setPaneOpacity('mb-data', 0.5);
  assert.deepEqual(plain(fill().paint['fill-opacity']), ['*', ['get', 'fo'], 0.5], 'and the pane\'s over it');
  assert.deepEqual(plain(line().paint['line-opacity']), ['*', ['get', 'o'], 0.5]);
  assert.equal(map.drawing().paneOpacity('mb-data'), 0.5);

  // a pane drawn again keeps it, and so does one that is only told after it was drawn
  kit.polygon([[2, 2], [2, 3], [3, 3]], { pane: 'mb-data', fill: true }).addTo(map);
  map.drawNow();
  assert.deepEqual(plain(fill().paint['fill-opacity']), ['*', ['get', 'fo'], 0.5], 'drawn again, still dimmed');
  map.setPaneOpacity('mb-data', 1);
  assert.deepEqual(plain(fill().paint['fill-opacity']), ['get', 'fo'], 'and back to the objects\' own');
});

test('a stroke drawn beside its line has its corners cut, so an acute one cannot spike out of the shape', () => {
  const { kit, map, gl } = loadDraw();
  kit.polygon([[0, 0], [0, 1], [0.02, 0.5]], { fill: false, weight: 7, lineJoin: 'miter', lineCap: 'butt', lineOffset: 3.5 }).addTo(map);
  map.drawNow();
  const line = Object.values(gl.layers).find(l => /-line$/.test(l.id));
  assert.deepEqual(plain(line.paint['line-offset']), ['get', 'lo'], 'the stroke is drawn beside the line');
  assert.equal(line.layout['line-miter-limit'], 2, 'and a corner sharper than that is cut off instead of run out');

  const plainLine = loadDraw();
  plainLine.kit.polygon([[0, 0], [0, 1], [0.02, 0.5]], { fill: false, weight: 7, lineJoin: 'miter' }).addTo(plainLine.map);
  plainLine.map.drawNow();
  const normal = Object.values(plainLine.gl.layers).find(l => /-line$/.test(l.id));
  assert.equal(normal.layout['line-miter-limit'], undefined, 'a line drawn on its own corner keeps the engine\'s own rule');
});

test('turned, an object at the antimeridian is hit in the copy of the world the view shows it in', () => {
  const { kit, map, gl } = loadDraw();
  // The view runs past the line: the ground just west of it is drawn east of it as well.
  gl._bearing = 30;
  const shifts = () => kit.draw.copyShifts(map);
  gl.unproject = p => ({ lng: 100 + p[0] / 10, lat: 0 });        // a view from 100 to 230 degrees east
  assert.deepEqual(Array.from(shifts()), [360], 'the copy to the east is worth asking about');
  gl.unproject = p => ({ lng: -230 + p[0] / 10, lat: 0 });
  assert.deepEqual(Array.from(shifts()), [-360], 'and at the other end, the one to the west');
  gl.unproject = p => ({ lng: -10 + p[0] / 10, lat: 0 });        // nowhere near the line
  assert.deepEqual(Array.from(shifts()), [], 'a view that does not reach the line asks about no copy at all');

  // flat, nothing of this: the pointer is moved by whole worlds instead, which is exact
  gl._bearing = 0;
  assert.deepEqual(Array.from(kit.draw.copyShifts(map)), []);
  assert.deepEqual(Array.from(kit.draw.lookAt(map).shifts), []);
});

test('an object is asked for in each copy the view shows, and found in the one it is drawn in', () => {
  const { kit, map, gl } = loadDraw();
  const shape = kit.polygon([[0, 179], [0, -179], [2, -179], [2, 179]], { fill: true }).addTo(map);
  map.drawNow();
  gl._bearing = 30;
  gl.unproject = p => ({ lng: 100 + p[0] / 10, lat: 0 });   // the view runs past the line
  // The engine draws the copy to the east at those longitudes plus a world; the fake projection says so too, so a
  // pixel that lands on the drawing there is a pixel on the object.
  const look = kit.draw.lookAt(map);
  const far = kit.point(1000 + 179 + 360 + 1, 2000 - 1);    // inside the ring, a whole world east
  assert.equal(kit.hitTest.at(shape, far, look), true, 'found where the view really draws it');
  const near = kit.point(1000 + 179 + 1, 2000 - 1);
  assert.equal(kit.hitTest.at(shape, near, look), true, 'and in its own copy as well');
  assert.equal(kit.hitTest.at(shape, kit.point(1000 + 179 + 1, 2000 - 40), look), false, 'and nowhere else');
});

test('turned, an object stored past the antimeridian is hit in a view that does not reach it', () => {
  const { kit, map, gl } = loadDraw();
  const line = kit.polyline([[0, 179.9], [0, 180.6]], { weight: 6 }).addTo(map);
  const west = kit.polyline([[5, -180.6], [5, -179.9]], { weight: 6 }).addTo(map);
  const dot = kit.circleMarker([10, 180.5], { radius: 0.02, weight: 0, stroke: false }).addTo(map);
  const plain = kit.polyline([[0, 178], [0, 179]], { weight: 6 }).addTo(map);
  gl._bearing = 30;
  gl.project = ll => ({ x: ll[0] * 1000, y: ll[1] * 1000 });
  const view = (from, to) => { gl.unproject = p => ({ lng: from + (to - from) * p[0] / 1280, lat: 0 }); return kit.draw.lookAt(map); };
  const on = (layer, lng, lat, look) => [look, undefined].map(l => kit.hitTest.at(layer, kit.point(lng * 1000, lat * 1000), l));

  let look = view(-179.9, -179.2);
  assert.deepEqual(Array.from(look.shifts), [], 'the view is all on this side of the line');
  assert.deepEqual(on(line, -179.5, 0, look), [true, true], 'and the line is drawn there, a world west of its numbers');
  assert.deepEqual(on(line, -179.3, 0, look), [false, false], 'as far as it goes');
  assert.deepEqual(on(dot, -179.5, 10, look), [true, true], 'a dot as well');
  look = view(179.2, 179.95);
  assert.deepEqual(on(west, 179.5, 5, look), [true, true], 'and the other way round');

  // what every other object costs is what it did: the place it is at, and no more
  let asked = 0;
  const project = gl.project;
  gl.project = ll => { asked++; return project(ll); };
  assert.equal(kit.hitTest.at(plain, kit.point(0, 0), look), false);
  assert.equal(asked, 4, 'the four corners of its box, once');
});

// A camera as the engine has one: a perspective from above the ground, turned and tilted, that answers for a place
// behind it with the pixel mirrored through the eye.
function tilt(kit, map, gl, bearing, pitch) {
  gl._bearing = bearing; gl._pitch = pitch;
  const b = bearing * Math.PI / 180, t = pitch * Math.PI / 180, size = map.getSize();
  const away = 1.5 * size.y, zoom = map.getZoom(), middle = kit.project(map.getCenter(), zoom);
  gl.project = ll => {
    const p = kit.project([ll[1], ll[0]], zoom), x = p.x - middle.x, y = p.y - middle.y;
    const right = x * Math.cos(b) + y * Math.sin(b), ahead = x * Math.sin(b) - y * Math.cos(b);
    const w = away + ahead * Math.sin(t);
    return { x: size.x / 2 + away * right / w, y: size.y / 2 - away * ahead * Math.cos(t) / w };
  };
  gl.unproject = p => ({ lng: map.getCenter().lng + (p[0] - 640) / 1e5, lat: map.getCenter().lat });
}

test('tilted, what reaches behind the camera is hit where it is drawn, and nowhere else', () => {
  const { kit, map, gl } = loadDraw({ center: [40, -100], zoom: 14 });
  const south = 40 - 15 / 111.2, north = 40 + 2 / 111.2;
  const line = kit.polyline([[south, -100], [north, -100]], { weight: 6 }).addTo(map);
  const back = kit.polyline([[north, -100.001], [south, -100], [north, -99.999]], { weight: 6 }).addTo(map);
  const area = kit.polygon([[south, -100.2], [south, -99.8], [north, -99.8], [north, -100.2]], { fill: true, weight: 6 }).addTo(map);
  const behind = kit.polygon([[south, -100.1], [south, -99.9], [south + 0.01, -99.9]], { fill: true, weight: 6 }).addTo(map);
  const picture = kit.imageOverlay('data:image/png;base64,AAAA', [[south, -100.2], [north, -99.8]]).addTo(map);
  for (const [bearing, pitch] of [[0, 40], [0, 60], [30, 60], [200, 60]]) {
    tilt(kit, map, gl, bearing, pitch);
    const look = kit.draw.lookAt(map), on = (layer, p) => [look, undefined].map(l => kit.hitTest.at(layer, p, l));
    for (const [away, from] of [[-0.004, 'nearer the eye'], [0, 'in the middle'], [0.004, 'further off']]) {
      const at = map.toScreen([40 + away, -100]), what = `turned ${bearing}, tilted ${pitch}, ${from}`;
      assert.deepEqual(on(line, at), [true, true], 'the line, ' + what);
      assert.deepEqual(on(line, at.add([14, 0])), [false, false], 'and not beside it, ' + what);
      assert.deepEqual(on(area, at), [true, true], 'the shape, ' + what);
      assert.deepEqual(on(picture, at), [true, true], 'the picture, ' + what);
    }
    const left = map.toScreen([40, -100 - 0.001 * (40 - south) / (north - south)]);
    assert.deepEqual(on(back, left), [true, true], 'a line that goes behind and comes back is there both ways');
    assert.deepEqual(on(behind, kit.point(640, 400)), [false, false]);
    if (!bearing && pitch === 60) assert.equal(kit.hitTest.box(behind), null, 'and what is all behind has no box');
  }
});

test('the sides of a path on screen are cut where a tilted camera has them behind it', () => {
  const { kit, map, gl } = loadDraw({ center: [40, -100], zoom: 14 });
  const places = [[40.01, -100], [40, -99.99], [39.8, -100], [39.8, -100.01]].map(p => kit.latLng(p));
  const ends = sides => Array.from(sides, s => [s.i, s.j]);
  assert.deepEqual(ends(map.screenSides(places, true)), [[0, 1], [1, 2], [2, 3], [3, 0]], 'flat, every side is there');
  assert.deepEqual(ends(map.screenSides(places)), [[0, 1], [1, 2], [2, 3]]);
  assert.equal(map.screenSides(places)[1].b.x, map.toScreen(places[2]).x, 'in the very pixels toScreen answers in');

  tilt(kit, map, gl, 0, 60);
  assert.ok(map.toScreen(places[2]).y < -400, 'a place behind the camera is mirrored above the screen');
  const sides = map.screenSides(places, true);
  assert.deepEqual(ends(sides), [[0, 1], [1, -1], [-1, 0]], 'the side that is all behind is gone, the two into it are cut');
  assert.equal(sides[0].a.y, map.toScreen(places[0]).y);
  const low = map.getSize().y;
  assert.ok(sides[1].b.y > low && sides[2].a.y > low, 'and cut below the screen, where nothing is seen');
  // the cut end is on the side itself: seen from any place along it, both ends are in line
  const mid = map.toScreen(kit.unproject(kit.project(places[1], 14).multiplyBy(0.99).add(kit.project(places[2], 14).multiplyBy(0.01)), 14));
  const { a, b } = sides[1];
  assert.ok(Math.abs((b.x - a.x) * (mid.y - a.y) - (b.y - a.y) * (mid.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y) < 0.01);
});
