// The two-block scale bar (js/scale.js): what it says, and what it costs to say it again.
//
// The bar is written afresh on every frame of a pan, so the one dear thing in it - asking the browser to write a
// number the way the reader's own language writes it - must not happen sixty times a second for a figure that has not
// changed. These cases drive the control itself, with a stand-in for the map and for the element it draws into.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// A span of the labels row, and the element the bar lives in: only what js/scale.js really touches.
function fakeEl() {
  const spans = ['0', '', ''].map(textContent => ({ textContent, style: {} }));
  return { className: '', style: {}, set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
    querySelectorAll: () => spans, spans };
}

// The map as the bar asks it: the view's size, two places across the middle of the screen, and the meters between
// them - so many meters a pixel, exactly, because what is being tested is the bar and not a projection's rounding.
function fakeMap(metersPerPixel, pitch) {
  return {
    getSize: () => ({ x: 1000, y: 600 }),
    getPitch: () => pitch || 0,
    containerPointToLatLng: p => ({ lat: 40, lng: -100 + p[0] * metersPerPixel / 85000, px: p[0] }),
    distance: (a, b) => Math.abs(b.px - a.px) * metersPerPixel,
    on() {}, off() {}
  };
}

function load(metersPerPixel) {
  const ctx = { window: { MB: { state: { units: 'metric' } } }, console };
  const el = fakeEl();
  ctx.document = { createElement: () => el };
  ctx.L = {
    Control: { extend: proto => function (options) { Object.assign(this, proto); this.options = Object.assign({}, proto.options, options); } },
    DomUtil: { create: () => el },
    DomEvent: { disableClickPropagation() {} }
  };
  vm.createContext(ctx);
  // Every time the page is asked to write a number out, counted - inside this sandbox, where the numbers the code
  // makes live. (Nothing of the host's is touched: the sandbox is thrown away with the case.)
  vm.runInContext('globalThis.formats = 0; const realFormat = Number.prototype.toLocaleString;' +
    'Number.prototype.toLocaleString = function (...a) { globalThis.formats++; return realFormat.apply(this, a); };',
  ctx, { filename: 'tests/scale.test.js (counting)' });
  vm.runInContext(read('js/util.js'), ctx, { filename: 'js/util.js' });
  vm.runInContext(read('js/scale.js'), ctx, { filename: 'js/scale.js' });
  const bar = new ctx.window.MB.TwoBlockScale({ maxWidth: 200 });
  bar.onAdd(fakeMap(metersPerPixel));
  return { bar, el, MB: ctx.window.MB, formats: () => ctx.formats, done: () => {} };
}

test('the bar says the two distances across its own width, in the units of the system in use', () => {
  const g = load(2); // 2 m a pixel: 200 px is 400 m, so the blocks are 200 m and 400 m
  try {
    assert.equal(g.el.spans[0].textContent, '0');
    assert.equal(g.el.spans[1].textContent, '200');
    assert.equal(g.el.spans[2].textContent, '400 m');
    assert.equal(g.el.style.width, '200px', 'and the bar is as wide as the distance it names');
  } finally { g.done(); }
});

test('tilted, the end figure alone says the distance is about that, and the middle one goes where both do not fit', () => {
  const g = load(2);
  const at = (metersPerPixel, pitch) => {
    g.bar._map = fakeMap(metersPerPixel, pitch);
    g.bar.update();
    return { mid: g.el.spans[1].textContent, midShown: g.el.spans[1].style.display !== 'none', end: g.el.spans[2].textContent, px: parseFloat(g.el.style.width) };
  };
  assert.deepEqual(at(2, 40), { mid: '200', midShown: true, end: '\u2248\u2009400 m', px: 200 }, 'room for both');
  assert.deepEqual(at(4.9, 40), { mid: '300', midShown: false, end: '\u2248\u2009600 m', px: 122 }, 'a short bar: the end figure alone');
  assert.deepEqual(at(4.9, 0), { mid: '300', midShown: true, end: '600 m', px: 122 }, 'flat, the end figure is shorter and both fit');
});

test('flat, the middle figure goes only from a bar so short that the end one would cover it', () => {
  const g = load(2);
  g.bar.options.maxWidth = 120; // (a phone's: js/ui.js)
  const mid = metersPerPixel => { g.bar._map = fakeMap(metersPerPixel); g.bar.update(); return [g.el.style.width, g.el.spans[1].style.display !== 'none']; };
  assert.deepEqual(mid(7.3), ['82px', false], '600 m on a phone at zoom 14');
  assert.deepEqual(mid(5.17), ['116px', true], 'and half a level closer, where there is room');
  g.bar.options.maxWidth = 200;
  assert.deepEqual(mid(2), ['200px', true]);
});

test('a figure the bar has written before is not written out again: a pan asks sixty times a second', () => {
  const g = load(2);
  try {
    const after = g.formats();
    for (let i = 0; i < 100; i++) g.bar.update();
    assert.equal(g.formats(), after, 'a hundred frames of the same two figures ask the browser nothing');
    assert.equal(g.el.spans[1].textContent, '200', 'and the bar still says what it said');
    assert.equal(g.el.spans[2].textContent, '400 m');
  } finally { g.done(); }
});

test('a figure that really changed is written out, and says the new distance', () => {
  const g = load(2);
  try {
    const before = g.formats();
    g.bar._map = fakeMap(20); // zoomed out: 20 m a pixel, so the blocks are 2 km and 4 km
    g.bar.update();
    assert.ok(g.formats() > before, 'the new figures are written out');
    assert.equal(g.el.spans[1].textContent, '2');
    assert.equal(g.el.spans[2].textContent, '4 km', 'and the units with them');
  } finally { g.done(); }
});

test('what is kept of the figures written is a handful, never a list that grows for ever', () => {
  const g = load(2);
  try {
    // every zoom and every latitude a session can reach, several times over
    for (let i = 1; i < 600; i++) { g.bar._map = fakeMap(i / 3); g.bar.update(); }
    const src = read('js/scale.js');
    assert.match(src, /if \(said\.size > 200\) said\.clear\(\);/, 'the store is emptied rather than left to grow');
    g.bar._map = fakeMap(2);
    g.bar.update();
    assert.equal(g.el.spans[1].textContent, '200', 'and the bar is right after all of it');
    assert.equal(g.el.spans[2].textContent, '400 m');
  } finally { g.done(); }
});
