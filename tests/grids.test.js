'use strict';
// Where a grid line is labeled (js/grids.js, labelSpot): at the first rail it crosses - the bottom edge of the
// clear area, with the figure above the point, or the left edge, with it beside the point.
//
// Which rail a line crosses is the whole question on a map that can be turned. North-up, meridians run down the
// screen and reach the bottom rail, parallels run across it and reach the left one, and labeling each by the kind
// of line it is works. Turned a quarter of the way round the two swap over, and a grid labeled by the kind of line
// loses every figure on it. Nothing here needs a map: the lines are given as screen points.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// js/grids.js, with only what its module body touches.
function loadGrids(map) {
  const ctx = {
    window: { MB: {} }, Math, Date, JSON, Number, String, Array, Object, isNaN,
    L: { point: (x, y) => ({ x, y }) },
    document: { getElementById: () => null }
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(read('js/grids.js'), ctx, { filename: 'js/grids.js' });
  const MB = ctx.window.MB;
  MB.escapeHtml = s => String(s);
  MB.map = map;
  return MB.grids;
}

// The clear area of a 1000 x 800 map, with the labels along its bottom and left edges.
const SPOTS = { a: { l: 10, r: 990, t: 10, b: 790, avoid: [] }, center: false, x: 10, y: 790 };
// The same map with the labels on its center lines.
const MIDDLE = { a: { l: 10, r: 990, t: 10, b: 790, avoid: [] }, center: true, x: 500, y: 400 };

const grids = loadGrids();

test('north-up, a meridian is labeled where it meets the bottom rail and a parallel where it meets the left one', () => {
  const meridian = [{ x: 400, y: 0 }, { x: 400, y: 800 }];   // down the screen
  const parallel = [{ x: 0, y: 300 }, { x: 1000, y: 300 }];  // across it

  const v = grids.labelSpot(meridian, '74\u00b0W', SPOTS);
  assert.deepEqual([v.cls, Math.round(v.p.x), Math.round(v.p.y)], ['v', 400, 790], 'above the point on the bottom rail');
  const h = grids.labelSpot(parallel, '40\u00b0N', SPOTS);
  assert.deepEqual([h.cls, Math.round(h.p.x), Math.round(h.p.y)], ['h', 10, 300], 'beside the point on the left rail');
});

test('flat and north-up, a line keeps to the rail of its own kind and never stands among the other kind\'s figures', () => {
  const flat = Object.assign({ flat: true }, SPOTS);
  // an easting leaning a little off the map: it meets the bottom outside the clear area, and the left rail inside it
  const easting = [{ x: 30, y: 0 }, { x: -20, y: 900 }];
  assert.equal(grids.labelSpot(easting, '80', flat, 'v'), null, 'no room on its own rail: no figure');
  assert.equal(grids.labelSpot(easting, '80', SPOTS, 'v').cls, 'h', 'where a turned map would put it on the other');
  // and one with room is where it always was, however short a piece of it is in view
  const stub = [{ x: 400, y: 791 }, { x: 403, y: 789 }]; // more across than down, being rounded to whole pixels
  assert.equal(grids.labelSpot(stub, '10', flat, 'v').cls, 'v');
  assert.equal(grids.labelSpot([{ x: 0, y: 300 }, { x: 1000, y: 310 }], '40', flat, 'h').cls, 'h');
});

test('turned a quarter of the way round, the lines swap rails and keep their figures', () => {
  // bearing 90: meridians run across the screen, parallels down it
  const meridian = [{ x: 0, y: 300 }, { x: 1000, y: 300 }];
  const parallel = [{ x: 400, y: 0 }, { x: 400, y: 800 }];

  const m = grids.labelSpot(meridian, '74\u00b0W', SPOTS);
  assert.ok(m, 'the meridian still has a figure on the map');
  assert.deepEqual([m.cls, Math.round(m.p.x), Math.round(m.p.y)], ['h', 10, 300],
    'labeled where it meets the left rail, and placed as that rail places a label');
  const p = grids.labelSpot(parallel, '40\u00b0N', SPOTS);
  assert.deepEqual([p.cls, Math.round(p.p.x), Math.round(p.p.y)], ['v', 400, 790], 'and the parallel at the bottom');
});

test('each kind of line keeps to its own rail where it can, so the two never interleave', () => {
  // half way round, both families reach both rails: a meridian still goes to the bottom and a parallel to the
  // left, rather than the pair of them alternating along whichever rail they happen to meet first
  const meridian = [{ x: 200, y: 0 }, { x: 700, y: 800 }];   // more down the screen than across it
  const parallel = [{ x: 0, y: 600 }, { x: 1000, y: 100 }];  // more across it than down
  assert.equal(grids.labelSpot(meridian, '74\u00b0W', SPOTS).cls, 'v', 'the meridian at the bottom');
  assert.equal(grids.labelSpot(parallel, '40\u00b0N', SPOTS).cls, 'h', 'and the parallel up the left');
});

test('a line slanting across a turned map takes the first rail it reaches', () => {
  // from the top left to the bottom right: it reaches the bottom rail
  const slanted = [{ x: 0, y: 0 }, { x: 1000, y: 1000 }];
  const spot = grids.labelSpot(slanted, '5\u00b0E', SPOTS);
  assert.equal(spot.cls, 'v');
  assert.deepEqual([Math.round(spot.p.x), Math.round(spot.p.y)], [790, 790]);

  // and one that leaves to the left before it ever reaches the bottom takes the left rail
  const other = grids.labelSpot([{ x: 500, y: 100 }, { x: -200, y: 500 }], '6\u00b0E', SPOTS);
  assert.equal(other.cls, 'h');
  assert.equal(Math.round(other.p.x), 10);
});

test('a line that reaches neither rail has no figure, and none is invented for it', () => {
  const away = [{ x: 600, y: 100 }, { x: 900, y: 300 }]; // nowhere near the bottom or the left
  assert.equal(grids.labelSpot(away, '7\u00b0E', SPOTS), null);
});

test('a figure that would fall outside the clear area is not placed at all', () => {
  // a meridian hard against the right edge: its label is wider than the room left for it
  const edge = [{ x: 988, y: 0 }, { x: 988, y: 800 }];
  assert.equal(grids.labelSpot(edge, '123\u00b045\u203267\u2033W', SPOTS), null, 'it would run off the clear area');
});

test('with the figures on the center lines, those are the two rails', () => {
  const meridian = [{ x: 400, y: 0 }, { x: 400, y: 800 }];
  const v = grids.labelSpot(meridian, '74\u00b0W', MIDDLE);
  assert.deepEqual([v.cls, Math.round(v.p.x), Math.round(v.p.y)], ['v', 400, 400], 'on the horizontal center line');
  const parallel = [{ x: 0, y: 300 }, { x: 1000, y: 300 }];
  const h = grids.labelSpot(parallel, '40\u00b0N', MIDDLE);
  assert.deepEqual([h.cls, Math.round(h.p.x), Math.round(h.p.y)], ['h', 500, 300], 'and on the vertical one');
});

test('over hills a line is followed as it lies, and labeled where it is seen', () => {
  // a parallel going up and down across the screen, with one stretch behind a hill: 100 px to a degree, a wave of 60 px
  const map = { hasTerrain: () => true, inSight: ll => ll[1] < 2 || ll[1] > 3, toScreen: ll => ({ x: ll[1] * 100, y: 400 + 60 * Math.sin(ll[1] * 3) }) };
  const on = loadGrids(map), line = on.onScreen([[40, 0], [40, 9]]);
  assert.ok(line.length > 100);
  const h = on.labelSpot(line, '40\u00b0N', { a: SPOTS.a, center: true, x: 500, y: 440 });
  assert.equal(h.cls, 'h');
  assert.ok(Math.abs(h.p.x - 500) < 0.1);
  assert.ok(Math.abs(h.p.y - (400 + 60 * Math.sin(15))) < 0.1, 'at the height the line has there');
  assert.deepEqual([on.placeOf(h)[0], Math.round(on.placeOf(h)[1] * 100) / 100], [40, 5]);
  // the bottom rail is crossed more than once: not where a hill is in front
  const all = on.crossing(line, 'y', 440, () => true), clear = on.crossing(line, 'y', 440, p => p.x > 180);
  assert.ok(Math.abs(all.y - 440) < 0.5 && all.x < 100);
  assert.ok(Math.abs(clear.y - 440) < 0.5 && clear.x > 300, 'the first that is in sight and clear: ' + clear.x);
});
