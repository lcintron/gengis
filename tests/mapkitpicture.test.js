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
  const images = [], frames = [];   // the drawings being decoded, and what waits for the next frame
  const screens = [];               // what waits to be told of a screen of another density
  const win = makeWindow(doc, { devicePixelRatio: 2, matchMedia: () => ({ matches: false, addEventListener: (type, fn) => screens.push(fn), removeEventListener() {} }), requestAnimationFrame(fn) { frames.push(fn); return 1; }, cancelAnimationFrame() {} });
  const ctx = Object.assign({
    Math, Date, JSON, Number, isNaN, parseFloat, parseInt, Array, Object, String, WeakMap, Set, Map, Promise, Error,
    URL, console, Image: function () { images.push(this); }, XMLSerializer: function () { this.serializeToString = () => '<svg/>'; },
    setTimeout, clearTimeout, encodeURIComponent
  }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js', 'js/mapkit/picture.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  return { kit: ctx.window.MB.kit, pictures: ctx.window.MB.kit.pictures, doc, images, frames,
    density(ratio) { ctx.window.devicePixelRatio = ratio; screens.splice(0).forEach(fn => fn()); } };
}

// Values made inside the sandbox are of its own realm, so they are compared by their contents.
const plain = v => JSON.parse(JSON.stringify(v));

const marker = (kit, html, extra) => kit.marker([0, 0], Object.assign({ icon: kit.divIcon(Object.assign({ className: 'mb-place', html }, extra && extra.icon)) }, extra && extra.marker));

/* The shop at work: labels that stand on a map, pictures that arrive when the test says so, and an engine that
 * keeps what it is given. `plan` is what the renderer does with a pane - it asks for each marker's picture. */
function shop() {
  const { kit, pictures, doc, images, frames, density } = load();
  const engine = { held: new Map(), hasImage: id => engine.held.has(id), addImage: (id, img) => engine.held.set(id, img), removeImage: id => engine.held.delete(id) };
  const pane = doc.createElement('div');
  const map = { engine: () => engine, whenStyleReady: fn => fn(), getPane: () => pane, _htmlCorner: () => 'translate3d(0px,0px,0)' };
  const box = { left: 100, top: 100, right: 122, bottom: 122, width: 22, height: 22 };
  const label = html => {
    const m = marker(kit, html || '<svg viewBox="0 0 24 24"></svg>');
    m._map = map;
    m.toPage = 0;
    m._drawAsElement = () => { m.toPage++; };
    m.options.icon.createIcon = () => {
      const el = doc.createElement('div');
      const drawing = { tagName: 'svg', getBoundingClientRect: () => box, getAttribute: () => 'x', setAttribute() {}, style: {}, cloneNode() { return drawing; } };
      el.getBoundingClientRect = () => box;
      Object.defineProperty(el, 'firstElementChild', { value: drawing });
      return el;
    };
    return m;
  };
  const canvas = { getContext: () => new Proxy({}, { get: (o, k) => (k === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } }) };
  const make = doc.createElement.bind(doc);
  doc.createElement = tag => (tag === 'canvas' ? Object.assign({}, canvas) : make(tag));
  const settle = () => new Promise(r => setImmediate(r));
  return {
    pictures, engine, label, images, density,
    plan(markers, pane) { let again = 0; const got = markers.map(m => pictures.need(m, pane || 'mb-places', () => { again++; })); return { got, told: () => again }; },
    // the next frame: what was asked for is measured, and its drawings are on their way
    async frame() { frames.splice(0).forEach(fn => fn()); await settle(); },
    // the drawings that are on their way arrive, whole or as an error
    async arrive(how) { images.splice(0).forEach(img => img[how || 'onload']()); await settle(); }
  };
}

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

/* ---------------------------------------------------------------- the shop at work */

test('a label no picture can be made of is tried twice, and then every marker that has it is given to the page', async t => {
  const said = t.mock.method(console, 'warn', () => {});
  const s = shop();
  const a = s.label(), b = s.label();
  for (let i = 0; i < 2; i++) {
    const asked = s.plan([a, b]);
    await s.frame();
    assert.equal(s.images.length, 1, 'one try for the two of them');
    await s.arrive('onerror');
    assert.equal(asked.told(), 1, 'and the pane is told to ask again');
    assert.deepEqual([a.toPage, b.toPage], [0, 0], 'which is when it is found out, not before');
  }
  assert.equal(said.mock.callCount(), 1, 'it is said, once');

  assert.deepEqual(s.plan([a, b]).got, [null, null]);
  assert.deepEqual([a.toPage, b.toPage], [1, 1], 'both are the page\'s now');
  await s.frame();
  assert.equal(s.images.length, 0, 'and nobody tries a third time');
});

test('a label asked for again while its drawing is on its way is not made a second time', async () => {
  const s = shop();
  const a = s.label();
  s.plan([a]);
  await s.frame();
  s.plan([a]);               // the pane is planned again before the drawing has arrived
  await s.frame();
  assert.equal(s.images.length, 1, 'one drawing is on its way');
  await s.arrive();
  assert.equal(s.engine.held.size, 1, 'and one picture is in the engine');
  const [rec] = s.plan([a]).got;
  assert.ok(rec && s.engine.held.has(rec.id), 'which is the one the label is drawn with');
});

test('a screen of another density: drawn again at the new one, and what the tiles still draw with stays', async () => {
  const s = shop();
  const a = s.label(), late = s.label('<svg viewBox="0 0 9 9"></svg>');
  const make = async () => { await s.frame(); await s.arrive(); };
  s.plan([a]);
  await make();
  const [two] = s.plan([a]).got;
  s.density(1.5);
  assert.equal(s.plan([a]).got[0], two, 'drawn at the same scale on both: the same picture, nothing made again');

  s.plan([late]);
  await s.frame();           // one is on its way as the density changes
  s.density(3);
  assert.ok(s.engine.held.has(two.id), 'not taken from under the tiles that show it');
  assert.equal(s.plan([a, late]).got.filter(Boolean).length, 0, 'the labels ask for sharper ones');
  await s.arrive();
  await make();
  const [three, other] = s.plan([a, late]).got;
  assert.ok(three.id !== two.id && s.engine.held.has(three.id) && s.engine.held.has(other.id));
  s.density(2);
  assert.equal(s.plan([a]).got[0], two, 'back on the first screen: its picture is still there');
});

test('a density that changes and changes back within a frame leaves no soft picture under a sharp one\'s name', async () => {
  const s = shop();
  const a = s.label();
  s.density(3);
  const asked = s.plan([a]);
  s.density(1);
  await s.frame();           // measured at the density of now, which is not the one it was asked for at
  await s.arrive();
  assert.equal(asked.told(), 1, 'the pane is told to ask again');
  assert.equal(s.engine.held.size, 0, 'and nothing was drawn');

  for (const [density, scale] of [[1, 2], [3, 3]]) {
    s.density(density);
    s.plan([a]);
    await s.frame();
    await s.arrive();
    assert.equal(s.plan([a]).got[0].pixelRatio, scale, 'as sharp as the screen');
  }
});

test('every pane that waits for a picture is told when it is there, whichever of them asked first', async () => {
  const s = shop();
  const one = s.plan([s.label()], 'mb-places'), two = s.plan([s.label()], 'mb-data-markers');
  await s.frame();
  const late = s.plan([s.label()], 'mb-imports');   // while the drawing is on its way
  await s.arrive();
  assert.deepEqual([one.told(), two.told(), late.told()], [1, 1, 1]);
  assert.equal(s.engine.held.size, 1, 'one picture for the three of them');

  // and when the marker the picture was to be made from has left the map: the others ask again
  const html = '<svg viewBox="0 0 9 9"></svg>', gone = s.label(html);
  s.plan([gone], 'mb-places');
  const still = s.plan([s.label(html)], 'mb-data-markers');
  gone._map = null;
  await s.frame();
  assert.equal(still.told(), 1);
});
