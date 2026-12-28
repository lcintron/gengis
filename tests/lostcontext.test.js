'use strict';
// The graphics context lost and given back, as a phone does to an app that was in the background: the engine throws
// its style away and builds it again as it was at the loss. Whatever the app changed meanwhile must throw nothing, and
// be on the map once the style is back - the same as if there had been no loss at all, which is what is compared here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDraw, read } = require('./drawkit');

const VIEW = { center: [40, -100], zoom: 14 };
const sq = (x, y) => [[40 + y / 1000, -100 + x / 1000], [40 + y / 1000, -99.998 + x / 1000], [40.002 + y / 1000, -99.998 + x / 1000]];
const SPEC = name => ({ kind: 'xyz', name, options: { attribution: name, minZoom: 0, maxZoom: 19 } });
const PIXEL = 'data:image/png;base64,AAAA';

// A map with a base map and some objects on it.
function drawn(opts) {
  const a = loadDraw(Object.assign({}, VIEW, opts));
  a.base = a.map.setBaseMap(SPEC('one'));
  a.objs = {
    shape: a.kit.polygon(sq(0, 0), { fill: true, weight: 2, fillPattern: 'diag' }), over: a.kit.polygon(sq(1, 0), { fill: true, weight: 4 }),
    line: a.kit.polyline(sq(5, 5), { weight: 3 }), dot: a.kit.circleMarker([40.001, -100.001], { radius: 6 }),
    picture: a.kit.imageOverlay(PIXEL, [[40, -100], [40.01, -99.99]])
  };
  Object.values(a.objs).forEach(o => o.addTo(a.map));
  a.gl.addImage('a label', { width: 1 }, {});
  a.map.drawNow();
  a.frame();
  return a;
}
// Everything the engine holds.
const holds = ({ gl }) => JSON.parse(JSON.stringify({ sources: gl.sources, layers: gl.layers, order: gl.order, images: Object.keys(gl.images).sort() }));

const CHANGES = {
  'another base map': a => a.map.setBaseMap(SPEC('two')),
  'two base maps, one after the other': a => { a.map.setBaseMap(SPEC('two')); a.map.setBaseMap(SPEC('three')); },
  'a sharper base map over the one there': a => { a.map.coverBaseMap(a.map.setBaseMap(SPEC('sharp'), { over: true })); },
  'and taken off again': a => { const b = a.map.setBaseMap(SPEC('sharp'), { over: true }); a.map.coverBaseMap(b); a.map.dropBaseMap(b); a.map.setBaseMap(SPEC('two')); },
  'the fade of the tiles': a => a.map.setTileFade(200),
  'a shape added': a => a.kit.polygon(sq(2, 2), { fill: true, fillPattern: 'dots' }).addTo(a.map),
  'a shape moved': a => a.objs.shape.setLatLngs(sq(9, 9)),
  'a shape removed': a => a.objs.over.remove(),
  'a picture on the ground removed': a => a.objs.picture.remove(),
  'one added': a => a.kit.imageOverlay(PIXEL, [[41, -100], [41.01, -99.99]]).addTo(a.map),
  'one made see-through': a => a.objs.picture.setOpacity(0.3),
  'a style': a => a.objs.line.setStyle({ color: '#ff0000', weight: 9, dashArray: '4 4' }),
  'the order': a => a.map.setDrawOrder([a.objs.over, a.objs.shape, a.objs.line]),
  'a pane made see-through': a => a.map.drawing().setPaneOpacity('overlayPane', 0.4),
  'the glow of a selection': a => a.objs.shape.setHighlight(true),
  'another project': a => { Object.values(a.objs).forEach(o => o.remove()); a.kit.polyline(sq(20, 20), {}).addTo(a.map); a.map.setBaseMap(SPEC('two')); a.map.setView([10, 10], 9); }
};

for (const [what, change] of Object.entries(CHANGES)) {
  test('changed while the graphics context is lost: ' + what, () => {
    const run = lost => {
      const a = drawn();
      if (lost === 'two in a row') { a.gl.lose(); a.gl.giveBack(); }      // (lost again before the style was parsed)
      if (lost) a.gl.lose();
      change(a);
      a.map.drawNow(); a.frame(); a.idle();
      if (lost) { assert.deepEqual([a.gl.order, Object.keys(a.gl.sources)], [[], []], 'nothing is told to an engine with no style'); a.gl.back(); }
      a.frame(); a.idle();
      // and an edit after it goes on from there
      a.objs.line.setLatLngs(sq(7, 7));
      a.map.drawNow(); a.idle();
      assert.deepEqual(a.said, []);
      return holds(a);
    };
    const want = run(false);
    assert.ok(want.order.length > 1);
    assert.deepEqual(run('once'), want);
    assert.deepEqual(run('two in a row'), want);
  });
}

test('lost in the middle of a drag, the shape is where it was let go', () => {
  const run = lost => {
    const a = drawn();
    for (let k = 0; k < 9; k++) {
      if (lost && k === 3) a.gl.lose();
      a.objs.shape.setLatLngs(sq(k, k));
      a.frame();
      if (lost && k === 6) a.gl.giveBack();
      if (lost && k === 7) a.gl.parsed();
    }
    a.frame(); a.idle();
    return holds(a);
  };
  assert.deepEqual(run(true), run(false));
});

test('lost before the map was ever drawn, it starts all the same', () => {
  const a = loadDraw(Object.assign({ notYet: true }, VIEW));
  a.gl._lostContextStyle = null;
  a.map.setBaseMap(SPEC('one'));
  a.kit.polygon(sq(0, 0), { fill: true }).addTo(a.map);
  a.gl.fire('webglcontextlost');          // (no style of its own to put aside yet)
  a.gl.back();
  assert.equal(a.map.baseMapOnMap(), true);
  assert.equal(a.gl.sources['mb-d-overlayPane'].data.features.length, 1);
});

test('a context that does not come back: editing goes on, and throws nothing', () => {
  const a = drawn();
  a.gl.lose();
  for (const change of Object.values(CHANGES)) change(a);
  a.map.drawNow(); a.frame(); a.idle();
  assert.equal(a.map.baseMapOnMap(), false);
  assert.equal(a.map.drawnPictureOf(a.objs.picture), null);
  assert.deepEqual(a.said, []);
});

test('one change that fails does not cost the map the ones after it', () => {
  const a = drawn();
  a.gl.lose();
  a.map.whenStyleReady(() => { throw new Error('no'); });
  a.map.setBaseMap(SPEC('two'));
  a.gl.back();
  assert.equal(a.map.baseMapOnMap(), true);
  assert.equal(a.said.length, 1);
});

test('the pictures and patterns are there after any number of losses, and those made while waiting too', () => {
  const a = drawn(), images = () => Object.keys(a.gl.images).sort();
  const had = images();
  assert.ok(had.includes('a label'));
  for (const times of [1, 2, 3, 4]) {
    a.gl.lose();
    a.map.whenStyleReady(() => a.gl.addImage('made at ' + times, {}, {}));
    for (let k = 1; k < times; k++) { a.gl.giveBack(); a.gl.lose(); }
    a.gl.back();
    had.push('made at ' + times);
    assert.deepEqual(images(), had.slice().sort(), times + ' in a row');
  }
});

test('a pane whose opacity is dragged while the context is lost waits once, and has the last of them', () => {
  const a = drawn();
  a.gl.lose();
  a.map.drawing().setPaneOpacity('overlayPane', 0.9);
  const n = a.map._styleWaiting.length;
  for (let k = 0; k < 50; k++) a.map.drawing().setPaneOpacity('overlayPane', k / 100);
  assert.equal(a.map._styleWaiting.length, n);
  a.gl.back();
  const want = drawn();
  want.map.drawing().setPaneOpacity('overlayPane', 0.49);
  assert.deepEqual(holds(a), holds(want));
});

// The engine's own name for the copy it puts aside, which the map hands back to it (js/mapkit/map.js, _styleGone).
test('the vendored engine keeps its copy of the style where the map looks for it', () => {
  const engine = read('vendor/maplibre/maplibre-gl-csp.js');
  for (const has of ['this._lostContextStyle=this._getStyleAndImages()', 'this._lostContextStyle.style&&this.setStyle(this._lostContextStyle.style,{diff:!1})',
    'this.style=null,this.fire(new It("webglcontextlost"', 'serialize(){if(!this._loaded)return;', 'this.style.imageManager.images=this._lostContextStyle.images']) assert.ok(engine.includes(has), has);
});
