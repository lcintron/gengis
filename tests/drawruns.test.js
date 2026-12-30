'use strict';
// The one promise the cut into runs makes (js/mapkit/draw.js): what is drawn over what is what the user put over
// what, wherever two objects really touch - at every zoom a plan is used for.
//
// Hundreds of random drawings are planned as the map plans them, and looked at pixel by pixel. What covers a pixel is
// worked out here on its own, from the objects' own paths and widths and from nothing the planner says about them;
// drawn one object at a time and drawn as the runs draw them, the same things have to show there, in the same order.
const test = require('node:test');
const assert = require('node:assert/strict');
const { counting } = require('./counting');         // (before the app's scripts are loaded)
const { loadDraw } = require('./drawkit');

// A seeded generator (xorshift32), so a drawing that fails can be made again from its number.
function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/* ---------------------------------------------------------------- a drawing */

const DASHES = [null, null, w => `${w * 3} ${w * 2}`, w => `0 ${w * 2.2}`, w => `${w * 7} ${w * 3}`];
const PATTERNS = [null, null, null, 'hachure', 'dots'];

// Lines, shapes with holes and without, circles, dots, pictures and a block of parcels sharing their borders, in no
// order, over a few hundred pixels of ground at `zoom` around `middle`.
function drawing(kit, seed, zoom, middle) {
  const next = rng(seed), pick = list => list[Math.floor(next() * list.length)];
  const deg = 360 / kit.scale(zoom);                    // a pixel, in degrees of longitude
  const spread = 120 + next() * 500;
  const at = (dx, dy) => [middle[0] + dy * deg * Math.cos(middle[0] * Math.PI / 180), middle[1] + dx * deg];
  const place = () => [(next() - 0.5) * spread, (next() - 0.5) * spread];
  const style = () => {
    const weight = pick([1, 2, 3, 3, 6, 12]), dash = pick(DASHES);
    return {
      weight, dashArray: dash && dash(weight), stroke: next() > 0.12, opacity: pick([1, 1, 1, 0.5]),
      lineCap: pick(['round', 'round', 'butt', 'square']), lineJoin: pick(['round', 'round', 'miter', 'bevel']),
      fill: next() > 0.15, fillOpacity: pick([0.2, 0.5, 1]), fillPattern: pick(PATTERNS)
    };
  };
  const plainStyle = style();
  const out = [];
  const count = 8 + Math.floor(next() * 40);
  for (let i = 0; i < count; i++) {
    const [x, y] = place(), kind = next(), size = 10 + next() * next() * 200;
    const near = () => at(x + (next() - 0.5) * size, y + (next() - 0.5) * size);
    if (kind < 0.35) out.push(kit.polyline(Array.from({ length: 2 + Math.floor(next() * 40) }, near), Object.assign(style(), { fill: false })));
    else if (kind < 0.65) out.push(kit.polygon(Array.from({ length: 3 + Math.floor(next() * 5) }, near), style()));
    else if (kind < 0.72) {                             // a square with a square hole in it
      const ring = r => [at(x - r, y - r), at(x + r, y - r), at(x + r, y + r), at(x - r, y + r)];
      out.push(kit.polygon([ring(size / 2), ring(size / 4)], style()));
    } else if (kind < 0.8) out.push(kit.circle(at(x, y), Object.assign(style(), { radius: size * deg * 111320 / 2 * Math.cos(middle[0] * Math.PI / 180) })));
    else if (kind < 0.9) out.push(kit.circleMarker(at(x, y), Object.assign(style(), { radius: 3 + next() * 12 })));
    else if (kind < 0.93) out.push(kit.imageOverlay('data:image/png;base64,AAAA', [at(x, y), at(x + size, y + size)]));
    else if (out.length) {                              // something put down again exactly over an earlier one
      const was = pick(out);
      if (was instanceof kit.Polygon && !(was instanceof kit.Circle)) out.push(kit.polygon(was.getLatLngs(), style()));
    }
  }
  if (next() > 0.4) {                                    // the parcels, all in one style or each in its own
    const [x, y] = place(), wide = 8 + next() * 30, own = next() > 0.6;
    const cells = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) cells.push([i, j]);
    for (const [i, j] of next() > 0.5 ? cells : cells.sort(() => next() - 0.5)) {
      const c = (a, b) => at(x + (i + a) * wide, y + (j + b) * wide);
      out.push(kit.polygon([c(0, 0), c(1, 0), c(1, 1), c(0, 1)], own ? style() : plainStyle));
    }
  }
  return out.sort(() => next() - 0.5);
}

/* ---------------------------------------------------------------- what covers a pixel */

// The object's paths in pixels at this zoom, straight from its own geometry.
function pathsOf(kit, layer, zoom) {
  if (layer instanceof kit.ImageOverlay) return [kit.draw.groundCorners(layer).concat([kit.draw.groundCorners(layer)[0]]).map(ll => kit.project(ll, zoom))];
  const g = kit.draw.geometryOf(layer);
  if (!g) return [];
  const paths = g.type === 'Point' ? [[g.coordinates, g.coordinates]] : g.type === 'LineString' ? [g.coordinates] : g.coordinates;
  return paths.map(path => path.map(c => kit.project([c[1], c[0]], zoom)));
}
function distance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}
// The parts of an object that cover the pixel, bottom first: its fill, and its stroke or its dot. A dash counts as
// covering its gaps, since where they fall is the engine's to say; and it hides nothing.
function covering(kit, it, p) {
  const o = it.layer.options, out = [];
  if (it.layer instanceof kit.ImageOverlay) return inside(it.paths, p) ? [{ slot: -1, hides: false }] : out;
  if (it.layer instanceof kit.CircleMarker && !(it.layer instanceof kit.Circle)) {
    const c = it.paths[0][0];
    return Math.hypot(p.x - c.x, p.y - c.y) < o.radius + (o.stroke === false ? 0 : o.weight) ? [{ slot: 4, hides: false }] : out;
  }
  if (o.fill && inside(it.paths, p)) out.push({ slot: o.fillPattern ? 1 : 0, hides: !o.fillPattern && o.fillOpacity >= 1 });
  if (o.stroke !== false) {
    let near = Infinity;
    for (const path of it.paths) for (let i = 1; i < path.length; i++) near = Math.min(near, distance(p, path[i - 1], path[i]));
    if (near < o.weight / 2) out.push({ slot: o.dashArray ? 3 : 2, hides: !o.dashArray && o.opacity >= 1 });
  }
  return out;
}
function inside(paths, p) {
  let into = false;
  for (const path of paths) for (let i = 1; i < path.length; i++) {
    const a = path[i], b = path[i - 1];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) into = !into;
  }
  return into;
}

// What is seen of a pile: the topmost thing that hides what is under it, and everything over that.
function seen(pile) {
  let from = 0;
  pile.forEach((part, i) => { if (part.hides) from = i; });
  return pile.slice(from).map(part => part.at + ':' + part.slot).join(' ');
}

/* Every pixel where something could be drawn in the wrong order: points along the strokes and to either side of
 * them, and places inside the shapes, of every object. Answers how many of them really had two objects on them, and
 * the first few at which the runs show something else than one object after another does. */
function lookOver(kit, layers, runs, zoom, next) {
  const world = kit.scale(zoom);
  const its = layers.map((layer, at) => ({ layer, at, run: runs[at], paths: pathsOf(kit, layer, zoom) }));
  for (const it of its) {
    const all = [].concat(...it.paths), m = 30;
    it.box = [Math.min(...all.map(p => p.x)) - m, Math.min(...all.map(p => p.y)) - m, Math.max(...all.map(p => p.x)) + m, Math.max(...all.map(p => p.y)) + m];
  }
  // (and in the copies of the world beside it, where something reaches into one)
  const shifts = its.some(it => it.box[0] < 0 || it.box[2] > world) ? [0, world, -world] : [0];
  const wrong = [];
  let met = 0;
  const look = p => {
    const pile = [];
    for (const it of its) for (const shift of shifts) {
      const q = { x: p.x + shift, y: p.y };
      if (q.x < it.box[0] || q.x > it.box[2] || q.y < it.box[1] || q.y > it.box[3]) continue;
      for (const part of covering(kit, it, q)) pile.push(Object.assign(part, { at: it.at, run: it.run }));
    }
    if (pile.length < 2 || pile[0].at === pile[pile.length - 1].at) return;
    met++;
    const byRuns = pile.slice().sort((a, b) => (a.run - b.run) || (a.slot - b.slot) || (a.at - b.at));
    if (seen(byRuns) !== seen(pile) && wrong.length < 3) wrong.push(`one by one ${seen(pile)}, in runs ${seen(byRuns)}`);
  };
  for (const it of its) {
    const w = it.layer.options.stroke === false ? 1 : it.layer.options.weight || 1;
    for (const path of it.paths) for (let n = 0; n < 9; n++) {
      const i = 1 + Math.floor(next() * (path.length - 1)), a = path[i - 1], b = path[i], t = next();
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, r = (next() - 0.5) * (w + 1.5), turn = next() * 7;
      look({ x: x + r * Math.cos(turn), y: y + r * Math.sin(turn) });
    }
    for (let n = 0; n < 6; n++) look({ x: it.box[0] + (it.box[2] - it.box[0]) * next(), y: it.box[1] + (it.box[3] - it.box[1]) * next() });
  }
  return { met, wrong };
}

/* ---------------------------------------------------------------- */

const itemsOf = (kit, layers) => layers.map(layer => (layer instanceof kit.ImageOverlay
  ? { solo: true, ink: kit.draw.pictureInk(layer) } : { solo: false, ink: kit.draw.inkOf(layer) }));

for (const [where, middle] of [['in the middle of the map', [40, -100]], ['across the antimeridian', [12, 179.9995]]]) {
  test('four hundred random drawings show the order they were made in, at every zoom of a plan: ' + where, () => {
    const { kit } = loadDraw();
    let met = 0, least = 0, together = 0;
    const count = middle[1] > 0 ? 100 : 300, first = +process.env.GENGIS_SEED || 1;     // (another number: other drawings)
    for (let seed = first; seed < first + count; seed++) {
      const at = 9 + (seed % 9), layers = drawing(kit, seed, at, middle), next = rng(seed + 7);
      // the plan the map makes at the zoom the drawing was made at, looked at from the bottom of its zooms to the top
      const view = kit.draw.planView(at + 0.5);
      const items = itemsOf(kit, layers), runs = kit.draw.runsOf(items, view);
      const zooms = [view.floor, at - 1, at, at + 0.5, view.floor + kit.draw.PLAN_ZOOMS - 0.1];
      for (const zoom of [zooms[seed % 5], zooms[(seed + 2) % 5]]) {
        const got = lookOver(kit, layers, runs, zoom, next);
        met += got.met;
        assert.deepEqual(got.wrong, [], `drawing ${seed}, planned at zoom ${view.floor} and seen at ${zoom}`);
      }
      least += Math.max(...runs) + 1;
      if (lookOver(kit, layers, layers.map(() => 0), at, next).wrong.length) together++;
    }
    assert.ok(met > count * 60, `there was enough to look at (${met} pixels under more than one object)`);
    // and the look itself can tell: put all in one run, most of these drawings come out wrong
    assert.ok(together > count * 0.8, `one run would have been wrong in ${together} of ${count}`);
    assert.ok(least < count * 14, `and they take ${(least / count).toFixed(1)} runs each`);
  });
}

test('parcels that share their borders need one run, unless a border would show it', () => {
  const { kit } = loadDraw();
  const parcels = style => {
    const out = [];
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
      const x = -100 + i * 0.001, y = 40 + j * 0.001;
      out.push(kit.polygon([[y, x], [y, x + 0.001], [y + 0.001, x + 0.001], [y + 0.001, x]], Object.assign({ fill: true, weight: 2 }, style)));
    }
    return out;
  };
  const runs = list => Math.max(...kit.draw.runsOf(itemsOf(kit, list), kit.draw.planView(15))) + 1;
  assert.equal(runs(parcels({})), 1, 'the next one\'s stroke covers all there is of the last one\'s in it');
  assert.ok(runs(parcels({ opacity: 0.5 })) > 1, 'a stroke seen through does not');
  assert.ok(runs(parcels({ dashArray: '6 4' })) > 1, 'nor does a dashed one');
  const mixed = parcels({});
  mixed[0].setStyle({ weight: 8 });
  assert.ok(runs(mixed) > 1, 'nor one narrower than what it lies over');
  // and one of them moved a little way into the next is over it
  const moved = parcels({});
  moved[1].setLatLngs(moved[1].getLatLngs()[0].map(ll => [ll.lat - 0.0003, ll.lng]));
  assert.equal(runs(moved), 2);
});

test('an object in the box of a shape whose outline crosses itself is over that shape', () => {
  const { kit } = loadDraw();
  const m = 0.001, at = (x, y) => [40 + y * m, -100 + x * m];
  const inTheNotch = [at(4.5, 1), at(5.5, 1), at(5.5, 2), at(4.5, 2)];     // under where the two sides cross
  const runs = ring => Array.from(kit.draw.runsOf(itemsOf(kit, [kit.polygon(ring, { fill: true, fillPattern: 'hachure', weight: 1 }),
    kit.polygon(inTheNotch, { fill: true, weight: 1 })]), kit.draw.planView(15)));
  assert.deepEqual(runs([at(0, 0), at(10, 10), at(10, 0), at(0, 10)]), [0, 1], 'what the engine fills there is its own to say');
  assert.deepEqual(runs([at(0, 0), at(5, 5), at(10, 0), at(10, 10), at(0, 10)]), [0, 0], 'a plain notch is not in the shape');
});

test('a plan holds for several zooms: it is made again only where the view leaves them, and sent only if it differs', () => {
  const { kit, map, gl, idle } = loadDraw({ center: [40, -100], zoom: 14 });
  const px = 360 / kit.scale(14);
  // a wide stroke, and a filled shape five pixels clear of it with a thinner one of its own
  kit.polyline([[40, -100], [40.001, -100]], { weight: 8 }).addTo(map);
  kit.polygon([[40, -100 + 30 * px], [40.001, -100 + 30 * px], [40.0005, -100 + 60 * px]], { fill: true, weight: 1 }).addTo(map);
  map.drawNow();
  const source = Object.keys(gl.sources)[0], runs = () => Array.from(gl.sources[source].data.features, f => f.properties.run);
  let sent = 0;
  const set = gl.sources[source].setData;
  gl.sources[source].setData = d => { sent++; set(d); };
  const zoomTo = z => { gl._zoom = z - 1; gl.fire('zoom'); };     // (the engine counts from one lower than the app)
  const arrive = () => { gl.fire('moveend'); idle(); };
  assert.deepEqual(runs(), [0, 0], 'they do not touch, so they share a run');
  let plans = 0;
  const itemsWere = map.drawing()._itemsOf;
  map.drawing()._itemsOf = function (pane) { plans++; return itemsWere.call(this, pane); };
  for (let z = 14; z >= 12; z -= 0.25) { zoomTo(z); arrive(); }
  for (let z = 12; z <= 17.75; z += 0.25) { zoomTo(z); arrive(); }
  assert.equal(plans, 0, 'three zooms out and six in, and nothing was planned again');
  for (let z = 14; z >= 11; z -= 0.25) zoomTo(z);
  assert.equal(plans, 0, 'nor while a zoom goes on, however far it goes');
  gl.isMoving = () => true; arrive();
  assert.equal(plans, 0);
  gl.isMoving = () => false; arrive();
  assert.equal(plans, 1, 'once it is over there is one plan more');
  assert.equal(sent, 1);
  assert.deepEqual(runs(), [0, 1], 'and there the stroke does reach the shape, which is over it');
  arrive();
  assert.equal(plans, 1);
});

test('an edit that needs one run more adds its layers and leaves the others where they are', () => {
  const { kit, map, gl } = loadDraw({ center: [40, -100], zoom: 14 });
  const square = (x, options) => kit.polygon([[40, x], [40.001, x], [40.001, x + 0.001], [40, x + 0.001]], Object.assign({ fill: true, weight: 2 }, options)).addTo(map);
  square(-100); const second = square(-99.99); square(-99.98);
  const picture = kit.imageOverlay('data:image/png;base64,AAAA', [[40.0002, -99.9798], [40.0008, -99.9792]]).addTo(map);
  map.drawNow();
  const source = gl.getSource('mb-d-overlayPane'), before = gl.order.slice();
  assert.equal(before.length, 3, 'one fill layer, one of lines, and the picture over them');
  assert.ok(/^mb-i-/.test(before[2]));

  const removed = [];
  const was = gl.removeLayer;
  gl.removeLayer = id => { removed.push(id); was(id); };
  second.setLatLngs([[40.0005, -99.9995], [40.0015, -99.9995], [40.0015, -99.9985], [40.0005, -99.9985]]);   // onto the first
  map.drawNow();
  assert.equal(gl.getSource('mb-d-overlayPane'), source, 'the source is the same one, told its new contents');
  assert.deepEqual(removed.filter(id => !/^mb-i-/.test(id)), [], 'nothing that is still wanted was taken off');
  assert.deepEqual(gl.order.filter(id => !/^mb-i-/.test(id)),
    ['mb-d-overlayPane-0-fill', 'mb-d-overlayPane-0-line', 'mb-d-overlayPane-1-fill', 'mb-d-overlayPane-1-line']);
  assert.equal(map.drawRunOf(second), 1);
  assert.equal(map.drawRunOf(picture), 1, 'the picture is over the strokes under it');
  assert.ok(gl.order.findIndex(id => /^mb-i-/.test(id)) > gl.order.indexOf('mb-d-overlayPane-0-line'));

  second.remove();
  map.drawNow();
  assert.deepEqual(gl.order, before, 'and gone again with the overlap');
});

test('a layer the new plan has no use for goes on drawing the old data until the new is in', () => {
  const { kit, map, gl } = loadDraw({ center: [40, -100], zoom: 14 });
  const ring = x => [[40, x], [40.001, x], [40.001, x + 0.001], [40, x + 0.001]];
  const square = (x, options) => kit.polygon(ring(x), Object.assign({ fill: true, weight: 2 }, options)).addTo(map);
  square(-100); square(-99.9995, { dashArray: '6 4' }); const third = square(-99.999);
  map.drawNow();
  const name = l => l.replace('mb-d-overlayPane-', ''), order = () => gl.order.map(name);
  const full = ['0-fill', '0-line', '1-fill', '1-dash', '2-fill', '2-line'];
  assert.deepEqual(order(), full);

  gl.slow = true;
  third.setLatLngs(ring(-99.99));                       // clear of the second one: the third run is not needed
  map.drawNow();
  assert.equal(map.drawRunOf(third), 0);
  assert.deepEqual(order(), full, 'what is on screen still needs every one of them');
  third.setLatLngs(ring(-99.999)); map.drawNow();       // and back, before the first change was in
  third.setLatLngs(ring(-99.99)); map.drawNow();
  assert.deepEqual(order(), full);
  gl.fire('sourcedata', { sourceId: 'another', isSourceLoaded: true });
  gl.fire('sourcedata', { sourceId: 'mb-d-overlayPane', isSourceLoaded: false });
  gl.fire('sourcedata', { sourceId: 'mb-d-overlayPane', isSourceLoaded: true, sourceDataType: 'metadata' });
  assert.deepEqual(order(), full);
  gl.dataIn('mb-d-overlayPane');
  assert.deepEqual(order(), ['0-fill', '0-line', '1-fill', '1-dash'], 'and once the new data is in, they are gone');

  // a layer that comes while others are on their way out goes in at its own place among them
  third.setLatLngs(ring(-99.999)); map.drawNow(); gl.dataIn('mb-d-overlayPane');
  third.setLatLngs(ring(-99.99)); third.setStyle({ dashArray: '6 4' }); map.drawNow();
  assert.deepEqual(order(), ['0-fill', '0-line', '0-dash', '1-fill', '1-dash', '2-fill', '2-line']);
  map.setPaneOpacity('overlayPane', 0.5);
  assert.ok(gl.layers['mb-d-overlayPane-2-fill'].paint['fill-opacity'].includes(0.5), 'they are still part of the pane');
  for (const l of [...map.drawing().panes.get('overlayPane').objs]) l.remove();
  map.drawNow();
  assert.deepEqual(gl.order, [], 'with nothing left to draw there is nothing to wait for');
  assert.equal(gl.getSource('mb-d-overlayPane'), null);
});

test('edits one after another leave everything in the order it was put down, whichever objects each of them asked about', () => {
  let met = 0, exact = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const at = 12 + seed % 4, { kit, map, gl, idle } = loadDraw({ center: [40, -100], zoom: at });
    const next = rng(seed + 500), pool = drawing(kit, seed, at, [40, -100]).concat(drawing(kit, seed + 40, at, [40, -100]));
    const layers = pool.splice(0, 30);
    layers.forEach(l => l.addTo(map));
    for (let step = 0; step < 12; step++) {
      const i = Math.floor(next() * layers.length), l = layers[i], what = next(), by = (next() - 0.5) * 60 * 360 / kit.scale(at);
      // (to points of its own: a shape put down again over another shares that one's)
      const shift = p => (Array.isArray(p) ? p.map(shift) : kit.latLng(p.lat, p.lng + by));
      if (what < 0.5 && l.getLatLngs) l.setLatLngs(shift(l.getLatLngs()));
      else if (what < 0.65 && l.setStyle) l.setStyle({ weight: 1 + Math.floor(next() * 12), fill: next() > 0.3 });
      else if (what < 0.8 && pool.length) { const l2 = pool.pop(); l2.addTo(map); layers.splice(i, 0, l2); }
      else if (what < 0.9 && layers.length > 5) { layers.splice(i, 1); l.remove(); }
      else layers.push(...layers.splice(i, 1));                                          // brought to the front
      map.setDrawOrder(layers);
      map.drawNow();
      if (next() > 0.8) idle();
      if (map.drawing().panes.get('overlayPane').plan.exact) exact++; else continue;
      const got = lookOver(kit, layers, layers.map(l => map.drawRunOf(l)), at, next);
      met += got.met;
      assert.deepEqual(got.wrong, [], `drawing ${seed}, edit ${step}`);
    }
    // every object built again, as an undo does: nothing is asked of any, and nothing moves
    idle();
    const runs = layers.map(l => map.drawRunOf(l));
    if (seed % 10 || !map.drawing().panes.get('overlayPane').plan.exact) continue;
    const again = layers.map(l => (l instanceof kit.ImageOverlay ? l : l instanceof kit.Circle ? kit.circle(l.getLatLng(), Object.assign({}, l.options))
      : l instanceof kit.CircleMarker ? kit.circleMarker(l.getLatLng(), Object.assign({}, l.options))
        : new l.constructor(JSON.parse(JSON.stringify(l.getLatLngs())), Object.assign({}, l.options))));
    layers.forEach((l, i) => { if (l !== again[i]) l.remove(); });
    again.forEach(l => l.addTo(map));
    map.setDrawOrder(again);
    map.drawNow();
    assert.deepEqual(again.map(l => map.drawRunOf(l)), runs);
    assert.ok(gl.order.length);
  }
  assert.ok(met > 5000 && exact > 400, `there was enough to look at (${met}, ${exact})`);
});

/* ---------------------------------------------------------------- thousands of objects */

const PLAIN = 'the plan by boxes';
// A town of them at zoom 14: overlapping shapes and lines, or parcels with shared borders.
function town(kit, kind, count) {
  const next = rng(77), px = 360 / kit.scale(14);
  const at = (x, y) => [40 + y * px * 0.766, -100 + x * px], wide = Math.ceil(Math.sqrt(count)), out = [];
  for (let i = 0; i < count; i++) {
    if (kind === 'parcels') {
      const x = (i % wide) * 20, y = Math.floor(i / wide) * 20;
      out.push(kit.polygon([at(x, y), at(x + 20, y), at(x + 20, y + 20), at(x, y + 20)], { fill: true, weight: 2 }));
      continue;
    }
    const x = next() * wide * 55, y = next() * wide * 55, r = 10 + next() * 50, ring = [0, 1, 2, 3, 4, 5].map(k => at(x + r * Math.cos(k), y + r * Math.sin(k)));
    out.push(i % 3 ? kit.polygon(ring, { fill: true, weight: 2 }) : kit.polyline(ring, { weight: 3 }));
  }
  return out;
}
function townMap(kind, count, zoom) {
  let steps;
  const app = loadDraw({ center: [40, -100], zoom }, ctx => { steps = counting(ctx); });
  const layers = town(app.kit, kind, count);
  const draw = () => { layers.forEach(l => l.addTo(app.map)); app.map.setDrawOrder(layers); app.map.drawNow(); };
  const move = l => { [].concat(...l.getLatLngs()).forEach(ll => { ll.lat += 3 * 360 / app.kit.scale(14); }); l.redraw(); app.map.drawNow(); };
  const pane = () => app.map.drawing().panes.get('overlayPane');
  const zoomTo = z => { app.gl._zoom = z - 1; app.gl.fire('zoom'); };
  return Object.assign(app, { layers, steps, draw, move, pane, zoomTo });
}
// How many pairs that meet at this zoom are in the wrong order. (What is no depth at all is what it is to the plan: a
// quarter of a pixel at the closest zoom it is for.)
function misplaced(kit, layers, runs, zoom) {
  const px = kit.scale(zoom), { eps } = kit.draw.planView(zoom), inks = layers.map(l => kit.draw.inkOf(l));
  let wrong = 0, pairs = 0;
  for (let j = 1; j < inks.length; j++) for (let i = 0; i < j; i++) {
    const a = inks[i], b = inks[j], m = 4 / px;
    if (a.box[2] + m < b.box[0] || a.box[0] - m > b.box[2] || a.box[3] + m < b.box[1] || a.box[1] - m > b.box[3]) continue;
    if (kit.draw.meeting(a, b, 0, px, eps) !== 2) continue;
    pairs++;
    if (runs[j] <= runs[i]) wrong++;
  }
  return { wrong, pairs };
}

test('with thousands of objects an edit takes about the steps of a plan by boxes at the most, at any zoom', async () => {
  for (const kind of ['mixed', 'parcels']) for (const zoom of [14, 11, 8, 5]) {
    const t = townMap(kind, 2000, zoom), what = `${kind}, zoom ${zoom}`;
    const open = await t.steps(t.draw);
    const boxes = await t.steps(() => t.kit.draw.plainRuns(t.layers.map(l => ({ box: t.kit.draw.boxOf(l), parts: t.kit.draw.drawParts(l) }))));
    // reading 2,000 objects and handing them over is some 200 steps each, planned or not
    assert.ok(open < 2 * boxes + 2000 * 250, `${what}: drawn at first in ${open} steps, ${PLAIN} takes ${boxes}`);
    t.idle();
    const one = t.layers[1001];
    for (let frame = 0; frame < 3; frame++) {
      const edit = await t.steps(() => t.move(one));
      assert.ok(edit < 2 * boxes + 2000 * 150, `${what}, frame ${frame} of a drag: ${edit} steps, ${PLAIN} takes ${boxes}`);
    }
    assert.equal(await t.steps(() => t.move(one), 'placing'), 0, `${what}: the whole of it is not asked for in a frame`);
  }
});

test('an edit asks about the edited object\'s neighbors only, and an undo that built everything again about none', async () => {
  const t = townMap('mixed', 3000, 14);
  t.draw(); t.idle();
  assert.ok(t.pane().plan.exact);
  const asked = await t.steps(() => t.move(t.layers[1500]), 'meeting');
  assert.ok(asked > 0 && asked < 100, `${asked} questions`);
  const runs = t.layers.map(l => t.map.drawRunOf(l));
  const again = await t.steps(() => {
    t.layers.forEach((l, i) => { l.remove(); t.layers[i] = new l.constructor(l.getLatLngs(), Object.assign({}, l.options)); });
    t.draw();
  }, 'meeting');
  assert.equal(again, 0);
  assert.deepEqual(t.layers.map(l => t.map.drawRunOf(l)), runs);
});

test('a zoom plans nothing until it is over, and what cannot be had from far out is asked for once', async () => {
  const t = townMap('mixed', 2000, 14);
  t.draw(); t.idle();
  const close = Array.from(t.gl.order);
  const zooming = await t.steps(() => { for (let z = 14; z >= 5; z -= 0.25) t.zoomTo(z); });
  assert.ok(zooming < 1000, `${zooming} steps in the zoom itself`);
  const arrive = () => { t.gl.fire('moveend'); t.idle(); };
  assert.equal(await t.steps(arrive, 'placing'), 1);
  assert.equal(t.pane().plan.exact, false, 'too much to ask: the pane is drawn by boxes');
  t.zoomTo(4);
  assert.equal(await t.steps(arrive, 'placing'), 0, 'and further out it is not tried again');
  t.move(t.layers[5]);
  assert.equal(await t.steps(arrive, 'placing'), 0, 'nor after an edit');
  t.zoomTo(14);
  arrive();
  assert.equal(t.pane().plan.exact, true);
  assert.ok(t.gl.order.length <= close.length + 4, 'close up it is as few layers as it was');
  t.zoomTo(5);
  assert.equal(await t.steps(arrive, 'placing'), 0, 'and out there again, it is remembered');
  assert.equal(t.pane().plan.exact, false);
});

test('at no zoom are more touching pairs in the wrong order than a plan by boxes has', () => {
  for (const kind of ['mixed', 'parcels']) for (const zoom of [14, 11, 8, 6]) {
    const t = townMap(kind, 700, zoom);
    t.draw();
    const boxes = Array.from(t.kit.draw.plainRuns(t.layers.map(l => ({ box: t.kit.draw.boxOf(l), parts: t.kit.draw.drawParts(l) }))).runs);
    const least = misplaced(t.kit, t.layers, boxes, zoom);
    const runs = () => t.layers.map(l => t.map.drawRunOf(l));
    assert.ok(misplaced(t.kit, t.layers, runs(), zoom).wrong <= least.wrong, `${kind}, zoom ${zoom}, as it opens`);
    t.idle();
    const now = misplaced(t.kit, t.layers, runs(), zoom);
    assert.ok(now.wrong <= least.wrong, `${kind}, zoom ${zoom}: ${now.wrong} of ${now.pairs}, by boxes ${least.wrong}`);
    if (t.pane().plan.exact) assert.equal(now.wrong, 0);
    assert.ok(t.pane().plan.exact || zoom < 11, `${kind}, zoom ${zoom}: close up the exact plan is to be had`);
    assert.ok(Math.max(...runs()) <= 1.5 * Math.max(24, ...boxes), 'and it is not bought with layers');
  }
});

test('a plan that cannot be drawn is given up until the pane changes, and only one is being made at a time', () => {
  const t = townMap('mixed', 700, 14), draws = t.map.drawing();
  t.draw();
  const real = draws._thought;
  let tried = 0;
  draws._thought = () => { tried++; throw new Error('no'); };
  t.idle();
  assert.equal(tried, 1);
  t.gl.fire('moveend'); t.idle();
  assert.equal(tried, 1);
  draws._thought = function (job) { tried++; return real.call(this, job); };
  t.move(t.layers[3]);
  for (let k = 0; k < 5; k++) t.gl.fire('moveend');
  t.idle();
  assert.equal(tried, 2);
  assert.equal(t.pane().plan.exact, true);
});

test('nothing piles up over many edits', () => {
  const t = townMap('parcels', 3000, 7);
  t.draw(); t.idle();
  const heap = () => { global.gc(); return process.memoryUsage().heapUsed / 1e6; };
  for (const zoom of [7, 13]) {
    t.zoomTo(zoom); t.gl.fire('moveend'); t.idle();
    for (let k = 0; k < 3; k++) t.move(t.layers[1500]);
    const before = heap();
    for (let k = 0; k < 40; k++) t.move(t.layers[1500 + k % 2]);
    const grown = heap() - before;
    assert.ok(grown < 6, `${grown.toFixed(1)} MB more after 40 edits at zoom ${zoom}`);
  }
});
