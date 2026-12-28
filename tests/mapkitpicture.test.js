'use strict';
// The pictures the engine draws the low panes' labels and icons with (js/mapkit/picture.js).
//
// What is checked here is the part that needs no browser: which markers may be drawn that way at all, what makes
// two of them the same picture, and the three little parsers that read what the stylesheet said - a text shadow, a
// drop-shadow filter and the ring round a dot. The drawing itself is a canvas and a layout, so how a label really
// comes out is checked by eye against v0.21.3 (out/screens/panes-*.png) and in the browser (tests/e2e).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The kit, as the page loads it, with no map: nothing here needs one.
function load() {
  const doc = makeDocument(['map']);
  const win = makeWindow(doc, { devicePixelRatio: 2, requestAnimationFrame(fn) { return 1; }, cancelAnimationFrame() {} });
  const ctx = Object.assign({
    Math, Date, JSON, Number, isNaN, parseFloat, parseInt, Array, Object, String, WeakMap, Set, Map, Promise, Error,
    URL, console, Image: function () {}, XMLSerializer: function () { this.serializeToString = () => '<svg/>'; },
    setTimeout, clearTimeout, encodeURIComponent
  }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js', 'js/mapkit/picture.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  return { kit: ctx.window.MB.kit, pictures: ctx.window.MB.kit.pictures, doc, warned: ctx.console };
}

// Values made inside the sandbox are of its own realm, so they are compared by their contents.
const plain = v => JSON.parse(JSON.stringify(v));

const marker = (kit, html, extra) => kit.marker([0, 0], Object.assign({ icon: kit.divIcon(Object.assign({ className: 'mb-place', html }, extra && extra.icon)) }, extra && extra.marker));

/* ---------------------------------------------------------------- what may be drawn as a picture */

test('a label of one span or one drawing may be a picture; anything else keeps its element', () => {
  const { kit, pictures } = load();
  assert.equal(pictures.takes(marker(kit, '<span>Trenton</span>')), true, 'one span of plain text');
  assert.equal(pictures.takes(marker(kit, '<span style="color:#fff">7°E</span>')), true, 'with a style of its own');
  assert.equal(pictures.takes(marker(kit, '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>')), true, 'one drawing');

  // and the refusals, each said once and no more (the second of a kind says nothing)
  assert.equal(pictures.takes(marker(kit, '<span>a</span><span>b</span>')), false, 'two children');
  assert.equal(pictures.takes(marker(kit, '<span>a <b>b</b></span>')), false, 'markup inside the span');
  assert.equal(pictures.takes(marker(kit, '<div>a</div>')), false, 'anything else');
  assert.equal(pictures.takes(marker(kit, '')), false, 'nothing at all');
  assert.equal(pictures.takes(marker(kit, '<span>a</span>', { marker: { draggable: true } })), false, 'one that can be dragged');
  assert.equal(pictures.takes(marker(kit, '<span>a</span>', { marker: { textMarker: true } })), false, 'a text box');
  assert.equal(pictures.takes(kit.marker([0, 0], { icon: kit.icon({ iconUrl: 'x.png' }) })), false, 'an icon that is a picture of its own');
});

test('two labels that read and look the same are one picture; anything that changes the look is another', () => {
  const { kit, pictures } = load();
  const key = m => pictures.keyOf(m);
  assert.equal(key(marker(kit, '<span>SW</span>')), key(marker(kit, '<span>SW</span>')), 'the same label twice');
  assert.notEqual(key(marker(kit, '<span>SW</span>')), key(marker(kit, '<span>NE</span>')), 'other words');
  assert.notEqual(key(marker(kit, '<span>SW</span>')), key(marker(kit, '<span>SW</span>', { icon: { className: 'mb-grid-label' } })), 'another class');
  assert.notEqual(key(marker(kit, '<span>SW</span>')), key(marker(kit, '<span>SW</span>', { icon: { iconSize: [22, 22] } })), 'another size');
  const one = marker(kit, '<span>SW</span>');
  const was = key(one);
  one._extraClass = 'mb-data-hl';     // the one a click picked out is drawn larger and with a glow
  assert.notEqual(key(one), was, 'a class the app adds to say something about it');
});

/* ---------------------------------------------------------------- what the stylesheet said */

test('a text shadow is read as the shadows it draws, back to front', () => {
  const { pictures } = load();
  const list = pictures.parse.shadows('rgba(0, 0, 0, 0.9) 0px 0px 2px, rgb(0, 0, 0) 0px 1px 2px');
  assert.equal(list.length, 2);
  // the last in the list is painted first, so that the first of them ends up on top, as the page draws them
  assert.deepEqual(plain(list[0]), { x: 0, y: 1, blur: 2, color: 'rgb(0, 0, 0)' });
  assert.deepEqual(plain(list[1]), { x: 0, y: 0, blur: 2, color: 'rgba(0, 0, 0, 0.9)' });
  assert.deepEqual(plain(pictures.parse.shadows('none')), [], 'no shadow at all');
  assert.deepEqual(plain(pictures.parse.shadows('')), []);
  // a shadow with no blur, and one offset up and to the left
  assert.deepEqual(plain(pictures.parse.shadows('#000 -1px -2px')), [{ x: -1, y: -2, blur: 0, color: '#000' }]);
});

test('a filter is read only when it is drop-shadows and nothing else', () => {
  const { pictures } = load();
  assert.deepEqual(plain(pictures.parse.filterShadows('drop-shadow(rgba(0, 0, 0, 0.5) 0px 1px 1px)')),
    [{ x: 0, y: 1, blur: 1, color: 'rgba(0, 0, 0, 0.5)' }]);
  assert.equal(pictures.parse.filterShadows('drop-shadow(rgb(255, 209, 102) 0px 0px 4px) drop-shadow(rgb(255, 209, 102) 0px 0px 2px)').length, 2,
    'the glow a picked-out icon is given');
  assert.deepEqual(plain(pictures.parse.filterShadows('none')), []);
  assert.deepEqual(plain(pictures.parse.filterShadows('blur(2px)')), [], 'a blur is not something this can draw');
  assert.deepEqual(plain(pictures.parse.filterShadows('drop-shadow(#000 0px 1px 1px) grayscale(1)')), [],
    'and neither is a drop-shadow with something else beside it');
});

test('the ring round a dot is read, and a shadow that is not a ring is not', () => {
  const { pictures } = load();
  assert.deepEqual(plain(pictures.parse.ring('rgba(0, 0, 0, 0.75) 0px 0px 0px 1.5px')), { spread: 1.5, color: 'rgba(0, 0, 0, 0.75)' });
  assert.equal(pictures.parse.ring('rgba(0, 0, 0, 0.75) 0px 2px 0px 1.5px'), null, 'one that is offset is not a ring');
  assert.equal(pictures.parse.ring('rgba(0, 0, 0, 0.75) 0px 0px 3px 1.5px'), null, 'nor one that is blurred');
  assert.equal(pictures.parse.ring('none'), null);
});

test('a list of shadows is split on its own commas, never on the ones inside a color', () => {
  const { pictures } = load();
  assert.deepEqual(plain(pictures.parse.splitTop('rgba(0, 0, 0, .9) 0 0 2px, #000 0 1px 2px')),
    ['rgba(0, 0, 0, .9) 0 0 2px', '#000 0 1px 2px']);
  assert.deepEqual(plain(pictures.parse.splitTop('none')), []);
});

/* ---------------------------------------------------------------- how many are kept */

test('the kit says how many pictures it is holding, and what it would warn about', () => {
  const { pictures } = load();
  assert.equal(pictures.count(), 0, 'none until a label asks for one');
  assert.ok(pictures.IDLE_KEEP > 0 && pictures.WARN_AT > pictures.IDLE_KEEP, 'it keeps some idle, and warns far later');
  assert.ok(pictures.MIN_SCALE >= 2, 'text is drawn at twice the size it is shown at, at least: at one it reads soft');
  assert.ok(pictures.MAX_SCALE >= pictures.MIN_SCALE);
});
