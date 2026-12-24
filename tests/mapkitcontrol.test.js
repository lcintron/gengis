'use strict';
// The furniture around the map (js/mapkit/control.js): the page helpers the app reaches the engine's DOM with
// (DomUtil, DomEvent, Browser), a control with a place in one of the map's four corners, the corner host itself,
// and the map's own two controls - the zoom buttons and the credits.
//
// Why it matters that each is held here: css/app.css lays the corners out as columns and js/ui.js and js/grids.js
// measure them to keep the toolbar and the grid labels clear of what is in them, so where a control is put and in
// what order decides what the user sees; the credits count each text, so a credit two sources share must stay up
// until the last of them goes (js/datalayers.js leans on exactly that); and the zoom buttons carry the data-mb-act
// a browser case presses, because no spec names the map library (tests/parity.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDocument, makeWindow } = require('./fakedom');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The kit as the page loads it, on a page of our own: the classes and the values first, then the furniture.
function loadKit(winExtra) {
  const doc = makeDocument(['map']);
  const win = makeWindow(doc, winExtra);
  const ctx = Object.assign({ Math, Date, JSON, Number, isNaN, Array, Object, String, WeakMap, Set, Promise }, win);
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/control.js']) vm.runInContext(read(f), ctx, { filename: f });
  return { kit: ctx.window.MB.kit, doc, win: ctx };
}

// A map, as far as a control asks one anything: four corners to be put in, and events to listen for.
function stubMap(kit, container) {
  const { corners } = kit.makeCorners(container);
  const map = kit.extend(Object.create(kit.Evented.prototype), {
    _zoom: 14, _min: 0, _max: 19, zoomed: [],
    cornerFor: pos => corners[pos] || null,
    getContainer: () => container,
    getZoom() { return this._zoom; },
    getMinZoom() { return this._min; },
    getMaxZoom() { return this._max; },
    zoomIn() { this.zoomed.push('in'); },
    zoomOut() { this.zoomed.push('out'); },
    addControl(c) { c.addTo(this); return this; },
    removeControl(c) { c.remove(); return this; }
  });
  return { map, corners };
}

/* ---------------------------------------------------------------- the page helpers */

test('an element is made with its classes and put where it was asked for', () => {
  const { kit, doc } = loadKit();
  const host = doc.getElementById('map');
  const el = kit.DomUtil.create('div', 'mb-one mb-two', host);
  assert.equal(el.tagName, 'DIV');
  assert.equal(el.className, 'mb-one mb-two');
  assert.equal(el.parentNode, host, 'inside the container it was given');
  // and with no container it is made and left alone, as the library's own does
  const loose = kit.DomUtil.create('span', 'mb-loose');
  assert.equal(loose.parentNode, null);
  assert.equal(kit.DomUtil.create('div').className, '', 'no class at all is no class, not "undefined"');
});

test('a class is added, removed and asked about, one name or several', () => {
  const { kit, doc } = loadKit();
  const el = kit.DomUtil.create('div', 'a', doc.body);
  kit.DomUtil.addClass(el, 'b c');
  assert.equal(kit.DomUtil.hasClass(el, 'b'), true);
  assert.equal(kit.DomUtil.hasClass(el, 'c'), true);
  kit.DomUtil.removeClass(el, 'a c');
  assert.equal(el.className, 'b');
  kit.DomUtil.setOpacity(el, 0.5);
  assert.equal(el.style.opacity, 0.5);
  kit.DomUtil.remove(el);
  assert.equal(el.parentNode, null, 'taken off the page');
});

test('a handler added with a context is called with it, and is found again when it is taken off', () => {
  const { kit, doc } = loadKit();
  const el = kit.DomUtil.create('div', '', doc.body);
  const seen = [];
  const owner = { name: 'owner' };
  function handler() { seen.push(this.name); }
  kit.DomEvent.on(el, 'click', handler, owner);
  el.dispatch('click');
  assert.deepEqual(seen, ['owner'], 'called with the context it was given');
  // off with the very function that was added: the bound copy has to be found again, or the handler leaks
  kit.DomEvent.off(el, 'click', handler, owner);
  el.dispatch('click');
  assert.deepEqual(seen, ['owner'], 'and off again');
  assert.equal(el.listeners('click').length, 0, 'nothing left listening');
});

test('a piece of furniture over the map keeps a press and a wheel to itself', () => {
  const { kit, doc } = loadKit();
  const el = kit.DomUtil.create('div', '', doc.body);
  kit.DomEvent.disableClickPropagation(el);
  kit.DomEvent.disableScrollPropagation(el);
  for (const type of ['mousedown', 'touchstart', 'dblclick', 'contextmenu', 'wheel']) {
    const e = el.dispatch(type);
    assert.equal(e.propagationStopped, true, type + ' does not reach the map');
    assert.equal(e._stopped, true, type + ' is marked as handled, so the map can tell');
  }
  // a click itself still goes through: the app's own buttons listen for it
  assert.equal(el.dispatch('click').propagationStopped, false);
});

test('stop() both prevents the default and stops the event, and each half can be had on its own', () => {
  const { kit, doc } = loadKit();
  const el = kit.DomUtil.create('div', '', doc.body);
  kit.DomEvent.on(el, 'a', e => kit.DomEvent.stop(e));
  kit.DomEvent.on(el, 'b', e => kit.DomEvent.preventDefault(e));
  kit.DomEvent.on(el, 'c', e => kit.DomEvent.stopPropagation(e));
  const a = el.dispatch('a'), b = el.dispatch('b'), c = el.dispatch('c');
  assert.deepEqual([a.defaultPrevented, a.propagationStopped], [true, true]);
  assert.deepEqual([b.defaultPrevented, b.propagationStopped], [true, false]);
  assert.deepEqual([c.defaultPrevented, c.propagationStopped], [false, true]);
});

test('the two facts about the device the app reads', () => {
  assert.equal(loadKit({ devicePixelRatio: 1 }).kit.Browser.retina, false);
  assert.equal(loadKit({ devicePixelRatio: 2 }).kit.Browser.retina, true, 'a high-density screen asks for @2x tiles');
  assert.equal(loadKit({ devicePixelRatio: 1.5 }).kit.Browser.retina, true);
  assert.equal(loadKit().kit.Browser.any3d, true, 'a browser that animates in 3D: the tiles may fade in');
  assert.equal(loadKit({ CSS: { supports: () => false } }).kit.Browser.any3d, false);
});

/* ---------------------------------------------------------------- the corners */

test('the map has four corners, above everything it draws, that let the pointer through', () => {
  const { kit, doc } = loadKit();
  const container = doc.getElementById('map');
  const { host, corners } = kit.makeCorners(container);
  assert.equal(host.className, 'mb-control-container');
  assert.equal(host.parentNode, container, 'inside the map\'s own element');
  assert.deepEqual(Object.keys(corners), ['topleft', 'topright', 'bottomleft', 'bottomright']);
  // the class names css/app.css lays each corner out by, and js/ui.js and js/grids.js measure them with
  assert.equal(corners.topleft.className, 'mb-top mb-left');
  assert.equal(corners.topright.className, 'mb-top mb-right');
  assert.equal(corners.bottomleft.className, 'mb-bottom mb-left');
  assert.equal(corners.bottomright.className, 'mb-bottom mb-right');
  assert.equal(host.children.length, 4, 'and nothing else in the host');
});

test('a control is put in its corner, is given the class the stylesheet knows, and comes off again', () => {
  const { kit, doc } = loadKit();
  const { map, corners } = stubMap(kit, doc.getElementById('map'));
  const Mine = kit.Control.extend({
    options: { position: 'bottomright' },
    onAdd() { this.added = true; return kit.DomUtil.create('div', 'mb-mine'); },
    onRemove() { this.removed = true; }
  });
  const c = new Mine();
  assert.equal(c.getPosition(), 'bottomright', 'its class\'s own place');
  c.addTo(map);
  assert.equal(c.added, true, 'onAdd was asked for the element');
  assert.equal(c.getContainer().parentNode, corners.bottomright);
  assert.equal(c.getContainer().classList.contains('mb-control'), true, 'the class the corner lays it out by');
  c.remove();
  assert.equal(c.removed, true);
  assert.equal(c.getContainer(), null);
  assert.equal(corners.bottomright.children.length, 0, 'and nothing left in the corner');
  // a place given to the object itself wins over its class's
  const other = new Mine({ position: 'topleft' });
  other.addTo(map);
  assert.equal(other.getContainer().parentNode, corners.topleft);
});

test('a bottom corner grows upwards and a top one downwards, which is the order the readouts stack in', () => {
  const { kit, doc } = loadKit();
  const { map, corners } = stubMap(kit, doc.getElementById('map'));
  const Mine = kit.Control.extend({ onAdd() { return kit.DomUtil.create('div', this.options.mark); } });
  ['first', 'second', 'third'].forEach(mark => new Mine({ position: 'bottomleft', mark }).addTo(map));
  assert.deepEqual(corners.bottomleft.children.map(c => c.className.split(' ')[0]), ['third', 'second', 'first'],
    'the newest control in a bottom corner goes above those already there');
  ['first', 'second'].forEach(mark => new Mine({ position: 'topright', mark }).addTo(map));
  assert.deepEqual(corners.topright.children.map(c => c.className.split(' ')[0]), ['first', 'second'],
    'and a top corner fills downwards');
});

test('a control moved to another corner is there and not in both', () => {
  const { kit, doc } = loadKit();
  const { map, corners } = stubMap(kit, doc.getElementById('map'));
  const c = new (kit.Control.extend({ onAdd() { return kit.DomUtil.create('div', 'mb-mine'); } }))({ position: 'topleft' });
  c.addTo(map);
  c.setPosition('bottomright');
  assert.equal(corners.topleft.children.length, 0);
  assert.equal(corners.bottomright.children.length, 1);
  assert.equal(c.getPosition(), 'bottomright');
});

/* ---------------------------------------------------------------- the zoom buttons */

test('the zoom buttons carry what a test presses them by, and step the map in and out', () => {
  const { kit, doc } = loadKit();
  const { map } = stubMap(kit, doc.getElementById('map'));
  const zoom = kit.control.zoom({ position: 'topright' }).addTo(map);
  const bar = zoom.getContainer();
  assert.equal(bar.classList.contains('mb-bar'), true);
  assert.equal(bar.classList.contains('mb-zoomctl'), true, 'the class the phone layout hides');
  const inBtn = bar.querySelector('[data-mb-act="zoom-in"]'), outBtn = bar.querySelector('[data-mb-act="zoom-out"]');
  assert.ok(inBtn && outBtn, 'both buttons are found by what they do, not by the library\'s own class');
  assert.equal(inBtn.getAttribute('aria-label'), 'Zoom in');
  assert.equal(outBtn.getAttribute('aria-label'), 'Zoom out');
  assert.equal(inBtn.getAttribute('role'), 'button');
  const press = el => el.dispatch('click');
  assert.equal(press(inBtn).defaultPrevented, true, 'the button is not a link that navigates');
  press(outBtn);
  assert.deepEqual(map.zoomed, ['in', 'out']);
});

test('a zoom button at the end of the map\'s range says so instead of doing nothing', () => {
  const { kit, doc } = loadKit();
  const { map } = stubMap(kit, doc.getElementById('map'));
  const zoom = kit.control.zoom().addTo(map);
  const inBtn = zoom.getContainer().querySelector('[data-mb-act="zoom-in"]');
  const outBtn = zoom.getContainer().querySelector('[data-mb-act="zoom-out"]');
  const state = () => [inBtn.classList.contains('mb-disabled'), outBtn.classList.contains('mb-disabled')];
  assert.deepEqual(state(), [false, false], 'in the middle of the range: both live');
  map._zoom = 19; map.fire('zoomend');
  assert.deepEqual(state(), [true, false], 'at the deepest level: no further in');
  assert.equal(inBtn.getAttribute('aria-disabled'), 'true');
  map._zoom = 0; map.fire('zoomend');
  assert.deepEqual(state(), [false, true], 'and at the shallowest: no further out');
  // the base map decides the range, so a change of base map has to be heard too
  map._zoom = 10; map._max = 10; map.fire('zoomlevelschange');
  assert.deepEqual(state(), [true, false], 'a base map that stops here');
});

/* ---------------------------------------------------------------- the credits */

test('the credits name what is on the map, and a text two sources share stays until the last of them goes', () => {
  const { kit, doc } = loadKit();
  const { map, corners } = stubMap(kit, doc.getElementById('map'));
  const credits = kit.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);
  const el = credits.getContainer();
  assert.equal(el.getAttribute('data-mb'), 'credits', 'what a browser case finds the credits by');
  assert.equal(el.classList.contains('mb-credits'), true);
  assert.equal(el.parentNode, corners.bottomleft);
  assert.equal(map.attributionControl, credits, 'the map answers for its own credits (js/datalayers.js asks it)');
  assert.equal(el.innerHTML, '', 'nothing on the map, nothing credited');

  credits.addAttribution('OpenStreetMap');
  assert.equal(el.innerHTML, 'OpenStreetMap');
  credits.addAttribution('FAA UDDS');
  assert.equal(el.innerHTML, 'OpenStreetMap | FAA UDDS', 'joined as the map has always joined them');

  // the same text from a second source: one of them going does not take it away
  credits.addAttribution('FAA UDDS');
  credits.removeAttribution('FAA UDDS');
  assert.equal(el.innerHTML, 'OpenStreetMap | FAA UDDS', 'the other source still needs it');
  credits.removeAttribution('FAA UDDS');
  assert.equal(el.innerHTML, 'OpenStreetMap', 'and with the last of them it goes');

  // a removal too many must not let the next add be swallowed
  credits.removeAttribution('FAA UDDS');
  credits.addAttribution('FAA UDDS');
  assert.equal(el.innerHTML, 'OpenStreetMap | FAA UDDS', 'a text put back is up again at once');
  // nothing at all is no credit
  credits.addAttribution('');
  credits.addAttribution(null);
  assert.equal(el.innerHTML, 'OpenStreetMap | FAA UDDS');
});

test('a provider\'s credit is put on the page as it was handed over, and nowhere else', () => {
  const { kit, doc } = loadKit();
  const { map } = stubMap(kit, doc.getElementById('map'));
  const credits = kit.control.attribution({ prefix: false }).addTo(map);
  // The one text that reaches the credits from a file or a project has already been sifted by MB.safeAttribution
  // (js/store.js): the kit adds no second path to the page and no escaping of its own, or a credit would be made
  // safe in one place and not in the other. What it is handed is what it writes.
  const sifted = '<a href="https://example.com/terms" target="_blank" rel="noopener">Terms</a>';
  credits.addAttribution(sifted);
  assert.equal(credits.getContainer().innerHTML, sifted);
  assert.equal(read('js/mapkit/control.js').includes('escapeHtml'), false, 'and no escaping of its own');
});
