'use strict';
// The map kit's own ground: class extension, events, and the value types (js/mapkit/class.js, js/mapkit/geo.js,
// MB.kit). The kit is GenGIS's own replacement for what the map library hands the app today, so that the app's
// ~300 MB.kit.* call sites survive the engine being replaced.
//
// Here it is held to what it must be on its own, with no map library anywhere near it: the arithmetic is written out
// a second time from the slippy-map and haversine formulas every tile server and every chart states, so that these
// are the numbers and not a recording of whatever the code does. Whether it agrees with the library the app is
// running on now was a question only a browser could put, and it was put and answered before the switch
// (MB.test.kitAgrees and tests/e2e/mapkit.spec.js, both deleted with the library they compared the kit against).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The kit, loaded as the page loads it and nothing else: no library, no document, no app.
function loadKit() {
  const ctx = { window: {}, Math, Date, JSON, Number, isNaN, Array, Object, String };
  vm.createContext(ctx);
  for (const f of ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js']) vm.runInContext(read(f), ctx, { filename: f });
  assert.ok(ctx.window.MB && ctx.window.MB.kit, 'the kit is on MB');
  return ctx.window.MB.kit;
}
const K = loadKit();

// Close enough to be the same number: a billionth of itself, which is float rounding and nothing more.
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)),
  `${what || ''}: ${a} is not ${b}`);
// The same for a pixel of the world, where the numbers are shares of a world that is K.scale(zoom) px across: that
// is the scale the rounding is on, so a billionth of it is the margin (a ten-millionth of a pixel at zoom 22).
const nearPx = (a, b, z, what) => assert.ok(Math.abs(a - b) <= 1e-9 * K.scale(z), `${what || ''}: ${a} is not ${b}`);
const ll = v => ({ lat: v.lat, lng: v.lng });
const xy = v => ({ x: v.x, y: v.y });
const box = b => ({ sw: ll(b.getSouthWest()), ne: ll(b.getNorthEast()) });

/* ---------------------------------------------------------------- the kit is loaded, and only once */

const KIT_FILES = ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js',
  'js/mapkit/map.js', 'js/mapkit/basemap.js'];

test('the page loads the kit, and the installed app keeps it', () => {
  const html = read('index.html'), sw = read('sw.js');
  for (const f of KIT_FILES) {
    assert.ok(html.includes(`<script src="${f}"></script>`), 'index.html loads ' + f);
    assert.ok(sw.includes(`'./${f}'`), 'the service worker keeps ' + f);
  }
  // Each file before the one that is built on it, and all of them before the app's own modules: the kit is the
  // vocabulary those modules speak.
  const order = KIT_FILES.map(f => html.indexOf(f));
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], KIT_FILES[i - 1] + ' comes before ' + KIT_FILES[i]);
  assert.ok(order[order.length - 1] < html.indexOf('js/util.js'), 'the kit comes before the app');
  // The engine itself is loaded before the kit, because the map facade is built on it.
  assert.ok(html.indexOf('vendor/maplibre/maplibre-gl-csp.js') < order[0], 'and the engine before the kit');
});

// The kit is what the app runs on, by its own name: no file reaches for the global of the library it took the place
// of. Nothing above js/mapkit/ reaches the engine itself.
test('the app runs on the kit, and only the kit reaches the engine', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'js'), { recursive: true }).filter(f => f.endsWith('.js'))) {
    assert.doesNotMatch(read('js/' + f), /\bwindow\.L\b|\btypeof L\b|(^|[^\w$.'"])L\.[A-Za-z_]/m, `js/${f} says L; the kit is MB.kit`);
  }
  const files = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js'));
  for (const f of files) {
    assert.equal(/\bmaplibregl\b/.test(read('js/' + f)), false,
      `js/${f} names the engine; only js/mapkit/ may (js/testhooks.js asks the facade, MB.map.engine())`);
  }
  // Inside the kit, four files: the map facade, and the three that hand the engine an address of ours to ask them
  // for a picture with (a base map's tiles, a picture on the ground, and the elevation tiles of the relief).
  const inKit = fs.readdirSync(path.join(ROOT, 'js', 'mapkit')).filter(f => f.endsWith('.js'))
    .filter(f => /\bmaplibregl\b/.test(read('js/mapkit/' + f)));
  assert.deepEqual(inKit, ['basemap.js', 'draw.js', 'map.js', 'terrain.js'], 'the facade and the three picture protocols, and nothing else');
});

/* ---------------------------------------------------------------- classes */

test('a class extends another: its methods, its options over the parent\'s, its statics and its mixins', () => {
  const Base = K.Class.extend({
    options: { position: 'bottomright', maxWidth: 200 },
    statics: { KIND: 'base' },
    initialize(name) { this.name = name; this.built = (this.built || 0) + 1; },
    label() { return 'base ' + this.name; }
  });
  const Child = Base.extend({
    options: { maxWidth: 80, color: 'red' },
    includes: [{ extra() { return 'extra'; } }],
    initialize(name) { Base.prototype.initialize.call(this, name); this.child = true; },
    label() { return 'child of ' + Base.prototype.label.call(this); }
  });

  const c = new Child('one');
  assert.equal(c.label(), 'child of base one', 'both halves of an overridden method');
  assert.equal(c.extra(), 'extra', 'a mixin is on the prototype');
  assert.equal(c.name, 'one');
  assert.equal(c.built, 1, 'the constructor ran once');
  assert.equal(c.child, true);
  assert.ok(c instanceof Child && c instanceof Base, 'and it is both kinds');
  assert.equal(Child.KIND, 'base', 'the parent\'s statics are the child\'s');
  assert.equal(typeof Child.extend, 'function', 'and so is the way to extend it again');

  // options: the parent's are the fallback, the child's win, and neither class's are ever written into
  assert.equal(c.options.position, 'bottomright');
  assert.equal(c.options.maxWidth, 80);
  assert.equal(c.options.color, 'red');
  assert.equal(new Base('two').options.maxWidth, 200, 'the parent\'s own options are untouched');
  assert.equal(Object.prototype.hasOwnProperty.call(Child.prototype.options, 'position'), false,
    'the child does not copy what it did not change');

  // and what one object is given is its own: the class's defaults stay the defaults
  K.setOptions(c, { maxWidth: 10, radius: 3 });
  assert.equal(c.options.maxWidth, 10);
  assert.equal(c.options.radius, 3);
  assert.equal(new Child('three').options.maxWidth, 80, 'the next object of that class still gets the default');
  assert.equal(Child.prototype.options.radius, undefined);

  // more methods and more defaults onto a class that already exists
  Child.include({ later() { return 'later'; } });
  Child.mergeOptions({ weight: 2 });
  assert.equal(new Child('four').later(), 'later');
  assert.equal(new Child('four').options.weight, 2);
  assert.equal(new Base('five').options.weight, undefined, 'and only onto that class');
});

test('a class with no options of its own, and one with no constructor at all', () => {
  const Plain = K.Class.extend({ hello() { return 'hello'; } });
  const p = new Plain();
  assert.equal(p.hello(), 'hello');
  assert.deepEqual(Object.keys(p.options), [], 'no options were declared, so it has an empty set of its own');
  const WithOptions = Plain.extend({ options: { a: 1 } });
  assert.equal(new WithOptions().options.a, 1);
});

// Every object has its own set from the moment it exists, with its class's behind it: an `initialize` that writes
// into options before calling setOptions itself must not be writing into the class's, and two objects of a class
// that declares options must never share one set.
test('every object has options of its own, even before its constructor asks for them', () => {
  const seen = [];
  const Kind = K.Class.extend({
    options: { a: 1 },
    initialize(mine) { this.options.b = mine; seen.push(this.options.a); }
  });
  const one = new Kind('one'), two = new Kind('two');
  assert.equal(one.options.b, 'one');
  assert.equal(two.options.b, 'two', 'not one set shared between them');
  assert.equal(Kind.prototype.options.b, undefined, 'and the class itself was not written into');
  assert.deepEqual(seen, [1, 1], 'the class\'s own options are there while the constructor runs');
  assert.equal(Object.prototype.hasOwnProperty.call(one, 'options'), true);
  // a class with no options at all still gives each object an empty set to write into
  const Bare = K.Class.extend({ initialize(mine) { this.options.only = mine; } });
  assert.equal(new Bare('a').options.only, 'a');
  assert.equal(new Bare('b').options.only, 'b', 'and these two have a set each as well');
  assert.equal(Bare.prototype.options, undefined, 'the class declared none');
});

test('something declared to run at the end of every constructor runs there, parents first', () => {
  const order = [];
  const Base = K.Class.extend({ initialize() { order.push('base init'); } });
  Base.addInitHook(() => order.push('base hook'));
  const Child = Base.extend({ initialize() { Base.prototype.initialize.call(this); order.push('child init'); } });
  Child.addInitHook(() => order.push('child hook'));
  new Child();
  assert.deepEqual(order, ['base init', 'child init', 'base hook', 'child hook']);
  // named, with arguments of its own
  const calls = [];
  const Named = K.Class.extend({ _wake(a) { calls.push(a); } });
  Named.addInitHook('_wake', 'up');
  new Named();
  assert.deepEqual(calls, ['up']);
});

test('an object is numbered once, and keeps that number', () => {
  const a = {}, b = {};
  assert.equal(K.stamp(a), K.stamp(a));
  assert.notEqual(K.stamp(a), K.stamp(b));
  assert.equal(typeof K.stamp(a), 'number');
});

/* ---------------------------------------------------------------- events */

const evented = () => new (K.Evented.extend({}))();

test('a handler is called with the event, and can be taken off again', () => {
  const o = evented(), seen = [];
  const fn = e => seen.push(e.type + ':' + e.what);
  assert.equal(o.on('click', fn), o, 'on hands the object back');
  assert.equal(o.listens('click'), true);
  o.fire('click', { what: 'one' });
  o.off('click', fn);
  assert.equal(o.listens('click'), false);
  o.fire('click', { what: 'two' });
  assert.deepEqual(seen, ['click:one']);
});

test('the event a handler is called with says what it is and what fired it', () => {
  const o = evented();
  let event = null;
  o.on('move', e => { event = e; });
  o.fire('move', { latlng: { lat: 1, lng: 2 } });
  assert.equal(event.type, 'move');
  assert.equal(event.target, o);
  assert.equal(event.sourceTarget, o);
  assert.deepEqual(event.latlng, { lat: 1, lng: 2 }, 'and carries what it was fired with');
  // the data it was fired with is copied, never handed over
  const data = { latlng: { lat: 1, lng: 2 } };
  o.fire('move', data);
  assert.notEqual(event, data);
  assert.equal(data.type, undefined);
});

test('several types at once, by name and as an object of handlers', () => {
  const o = evented(), seen = [];
  o.on('zoom  zoomend move', e => seen.push(e.type));
  o.fire('zoom'); o.fire('zoomend'); o.fire('move'); o.fire('drag');
  assert.deepEqual(seen, ['zoom', 'zoomend', 'move']);
  o.off('zoom zoomend');
  seen.length = 0;
  o.fire('zoom'); o.fire('move');
  assert.deepEqual(seen, ['move']);

  const seen2 = [];
  const handlers = { add: () => seen2.push('add'), remove: () => seen2.push('remove') };
  o.on(handlers);
  o.fire('add'); o.fire('remove');
  assert.deepEqual(seen2, ['add', 'remove']);
  o.off(handlers);
  o.fire('add');
  assert.deepEqual(seen2, ['add', 'remove']);
});

test('a handler keeps the context it was given, and is found again by it', () => {
  const o = evented(), ctx = { seen: [] };
  const fn = function (e) { this.seen.push(e.type); };
  o.on('click', fn, ctx);
  o.fire('click');
  assert.deepEqual(ctx.seen, ['click']);
  // the same handler with another context is another listener
  const other = { seen: [] };
  o.on('click', fn, other);
  o.fire('click');
  assert.deepEqual(ctx.seen, ['click', 'click']);
  assert.deepEqual(other.seen, ['click']);
  // and taking one off leaves the other
  o.off('click', fn, ctx);
  o.fire('click');
  assert.deepEqual(ctx.seen, ['click', 'click']);
  assert.deepEqual(other.seen, ['click', 'click']);
  // the same handler and the same context twice over is one listener, not two
  o.off();
  o.on('click', fn, ctx); o.on('click', fn, ctx);
  ctx.seen.length = 0;
  o.fire('click');
  assert.deepEqual(ctx.seen, ['click']);
});

test('once is called once', () => {
  const o = evented(), seen = [];
  o.once('load', e => seen.push(e.type));
  o.fire('load'); o.fire('load');
  assert.deepEqual(seen, ['load']);
  assert.equal(o.listens('load'), false, 'and is gone afterwards');
  o.once('a b', e => seen.push(e.type));
  o.fire('a'); o.fire('b'); o.fire('a');
  assert.deepEqual(seen, ['load', 'a', 'b']);
});

test('off with nothing at all takes every handler off', () => {
  const o = evented(), seen = [];
  o.on('click move', () => seen.push(1));
  o.off();
  o.fire('click'); o.fire('move');
  assert.deepEqual(seen, []);
  assert.equal(o.listens('click'), false);
});

test('a handler taken off while its own type is firing is not called afterwards', () => {
  const o = evented(), seen = [];
  const second = () => seen.push('second');
  o.on('click', () => { seen.push('first'); o.off('click', second); });
  o.on('click', second);
  o.fire('click');
  assert.deepEqual(seen, ['first'], 'the one that was taken off did not run');
  // and one added while firing is not called by the same event either
  seen.length = 0;
  o.off();
  o.on('click', () => { seen.push('first'); o.on('click', () => seen.push('added')); });
  o.fire('click');
  assert.deepEqual(seen, ['first']);
});

test('firing a type nothing listens for does nothing at all', () => {
  const o = evented();
  assert.equal(o.fire('nothing'), o);
  assert.equal(o.fire('nothing', { a: 1 }), o);
});

/* ---------------------------------------------------------------- a place on the ground */

test('a place can be written as two numbers, an array or an object', () => {
  assert.deepEqual(ll(K.latLng(40.5, -74.25)), { lat: 40.5, lng: -74.25 });
  assert.deepEqual(ll(K.latLng([40.5, -74.25])), { lat: 40.5, lng: -74.25 });
  assert.deepEqual(ll(K.latLng({ lat: 40.5, lng: -74.25 })), { lat: 40.5, lng: -74.25 });
  assert.deepEqual(ll(K.latLng({ lat: 40.5, lon: -74.25 })), { lat: 40.5, lng: -74.25 }, 'lon as well as lng');
  assert.equal(K.latLng([40.5, -74.25, 120]).alt, 120, 'and a height where there is one');
  assert.equal(K.latLng({ lat: 1, lng: 2, alt: 0 }).alt, 0, 'a height of zero is a height');
  assert.equal(K.latLng(1, 2).alt, undefined);
  assert.deepEqual(ll(K.latLng('40.5', '-74.25')), { lat: 40.5, lng: -74.25 }, 'numbers written as words');
  // a place that is already one comes straight back
  const p = K.latLng(1, 2);
  assert.equal(K.latLng(p), p);
  // and what is no place at all
  assert.equal(K.latLng(null), null);
  assert.equal(K.latLng(undefined), undefined);
  assert.equal(K.latLng([40.5]), null);
  assert.equal(K.latLng([1, 2, 3, 4]), null);
  assert.equal(K.latLng([[1, 2], [3, 4]]), null);
  assert.equal(K.latLng({ lng: 2 }), null, 'no latitude is no place');
  assert.equal(K.latLng(40.5), null, 'one number is no place');
  assert.throws(() => K.latLng(NaN, 0), /Invalid LatLng/);
  assert.throws(() => K.latLng('north', 'west'), /Invalid LatLng/);
  assert.throws(() => K.latLng({ lat: 1 }), /Invalid LatLng/, 'an object with no longitude at all');
});

test('two places are the same place within a margin', () => {
  const a = K.latLng(40.5, -74.25);
  assert.equal(a.equals([40.5, -74.25]), true);
  assert.equal(a.equals([40.5, -74.25 + 1e-10]), true, 'a tenth of a millimeter is the same place');
  assert.equal(a.equals([40.5, -74.25 + 1e-8]), false, 'a centimeter is not');
  assert.equal(a.equals([40.6, -74.25], 0.5), true, 'with a margin of its own');
  assert.equal(a.equals(null), false);
  assert.equal(a.equals(undefined), false);
});

test('how far apart two places are over the ground', () => {
  // the haversine, written out again: the great circle on a sphere of 6371000 m, which is what every measurement the
  // app shows is made of
  const R = 6371000, d = Math.PI / 180;
  const haversine = (a, b) => {
    const s1 = Math.sin((b[0] - a[0]) * d / 2), s2 = Math.sin((b[1] - a[1]) * d / 2);
    const h = s1 * s1 + Math.cos(a[0] * d) * Math.cos(b[0] * d) * s2 * s2;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };
  const pairs = [
    [[0, 0], [0, 1]], [[0, 0], [1, 0]], [[40.7128, -74.006], [51.5074, -0.1278]],
    [[0, 179.5], [0, -179.5]], [[89, 0], [89, 180]], [[90, 0], [-90, 0]], [[0, 0], [0, 0]],
    [[-33.8688, 151.2093], [-54.8019, -68.303]]
  ];
  for (const [a, b] of pairs) {
    near(K.distance(a, b), haversine(a, b), 'distance ' + a + ' -> ' + b);
    near(K.latLng(a).distanceTo(b), haversine(a, b), 'distanceTo ' + a + ' -> ' + b);
  }
  near(K.distance([0, 0], [0, 1]), 111194.92664455873, 'a degree of longitude at the equator');
  near(K.distance([0, 0], [90, 0]), R * Math.PI / 2, 'equator to pole is a quarter of the way round');
  assert.equal(K.distance([0, 0], [0, 0]), 0);
  // one degree east and one degree west of the antimeridian is two degrees apart, not 358
  near(K.distance([0, 179], [0, -179]), haversine([0, 179], [0, -179]), 'across the antimeridian');
  assert.ok(K.distance([0, 179], [0, -179]) < 230000, 'the short way round');
});

test('a place written with its longitude inside one turn', () => {
  assert.deepEqual(ll(K.latLng(10, 200).wrap()), { lat: 10, lng: -160 });
  assert.deepEqual(ll(K.latLng(10, -200).wrap()), { lat: 10, lng: 160 });
  assert.deepEqual(ll(K.latLng(10, 540).wrap()), { lat: 10, lng: -180 }, 'a turn and a half lands on the antimeridian');
  assert.deepEqual(ll(K.latLng(10, 180).wrap()), { lat: 10, lng: 180 }, 'the antimeridian stays where it was written');
  assert.deepEqual(ll(K.latLng(10, -180).wrap()), { lat: 10, lng: -180 });
  assert.deepEqual(ll(K.latLng(95, 0).wrap()), { lat: 95, lng: 0 }, 'latitude is left as it is');
  assert.equal(K.latLng(1, 2, 30).wrap().alt, 30, 'and a height is kept');
});

test('a square of ground of a given size around a place', () => {
  // the size is read off the equator (40075017 m round the world), which is not the sphere a distance is measured
  // on (6371000 m radius, so 40030230 m round) - so the box is a thousandth short of a kilometer when measured. That
  // is the library's own arithmetic, and the app's saved circles and areas were written against it.
  const HALF = 180 * 1000 / 40075017; // half a kilometer, in degrees of latitude
  const b = K.latLng(0, 0).toBounds(1000);
  near(b.getNorth(), HALF, 'half a kilometer north in degrees');
  near(b.getSouth(), -HALF);
  near(b.getEast(), HALF, 'and the same to the east at the equator');
  near(K.distance([b.getSouth(), 0], [b.getNorth(), 0]), 1000 * (2 * Math.PI * 6371000) / 40075017,
    'measured on the ground: a thousandth short of a kilometer');
  const far = K.latLng(60, 0).toBounds(1000);
  near(far.getEast(), HALF / Math.cos(Math.PI / 180 * 60), 'wider in degrees the further from the equator');
  assert.ok(far.getEast() - far.getWest() > b.getEast() - b.getWest());
  near(far.getNorth() - 60, HALF, 'and as tall in degrees as anywhere else');
  const none = K.latLng(10, 20).toBounds(0);
  assert.deepEqual(box(none), { sw: { lat: 10, lng: 20 }, ne: { lat: 10, lng: 20 } });
});

/* ---------------------------------------------------------------- a box of ground */

test('a box of ground is built from its corners, however they are given', () => {
  const want = { sw: { lat: 40.4, lng: -74.3 }, ne: { lat: 41, lng: -73.6 } };
  assert.deepEqual(box(K.latLngBounds([40.4, -74.3], [41, -73.6])), want);
  assert.deepEqual(box(K.latLngBounds([[40.4, -74.3], [41, -73.6]])), want);
  assert.deepEqual(box(K.latLngBounds([[41, -73.6], [40.4, -74.3]])), want, 'the corners the wrong way round');
  assert.deepEqual(box(K.latLngBounds([[40.6, -74.1], [40.4, -73.6], [41, -74.3]])), want, 'a whole list of places');
  const made = K.latLngBounds([40.4, -74.3], [41, -73.6]);
  assert.equal(K.latLngBounds(made), made, 'a box that is already one comes straight back');
  assert.equal(K.latLngBounds().isValid(), false, 'a box with no corners holds nothing');
  assert.equal(K.latLngBounds([]).isValid(), false);
});

test('a box says where its edges and its corners are', () => {
  const b = K.latLngBounds([40.4, -74.3], [41, -73.6]);
  assert.equal(b.getSouth(), 40.4);
  assert.equal(b.getNorth(), 41);
  assert.equal(b.getWest(), -74.3);
  assert.equal(b.getEast(), -73.6);
  assert.deepEqual(ll(b.getSouthWest()), { lat: 40.4, lng: -74.3 });
  assert.deepEqual(ll(b.getNorthEast()), { lat: 41, lng: -73.6 });
  assert.deepEqual(ll(b.getNorthWest()), { lat: 41, lng: -74.3 });
  assert.deepEqual(ll(b.getSouthEast()), { lat: 40.4, lng: -73.6 });
  near(b.getCenter().lat, 40.7, 'the middle');
  near(b.getCenter().lng, -73.95);
  assert.equal(b.toBBoxString(), '-74.3,40.4,-73.6,41', 'west, south, east, north');
  assert.equal(b.equals([[40.4, -74.3], [41, -73.6]]), true);
  assert.equal(b.equals([[40.4, -74.3], [41, -73.5]]), false);
  assert.equal(b.equals(null), false);
});

test('a box grows to hold a place, or another box', () => {
  const b = K.latLngBounds([40.4, -74.3], [41, -73.6]);
  assert.equal(b.extend([42, -70]), b, 'extend hands the box back');
  assert.deepEqual(box(b), { sw: { lat: 40.4, lng: -74.3 }, ne: { lat: 42, lng: -70 } });
  b.extend(K.latLngBounds([30, -80], [31, -79]));
  assert.deepEqual(box(b), { sw: { lat: 30, lng: -80 }, ne: { lat: 42, lng: -70 } });
  b.extend(null);
  assert.deepEqual(box(b), { sw: { lat: 30, lng: -80 }, ne: { lat: 42, lng: -70 } }, 'nothing changes nothing');
  b.extend(K.latLngBounds());
  assert.deepEqual(box(b), { sw: { lat: 30, lng: -80 }, ne: { lat: 42, lng: -70 } }, 'and so does an empty box');
  // a box with no corners becomes exactly what it is first given, not a box from the middle of the ocean
  const fresh = K.latLngBounds().extend([10, 20]);
  assert.deepEqual(box(fresh), { sw: { lat: 10, lng: 20 }, ne: { lat: 10, lng: 20 } });
  assert.deepEqual(box(K.latLngBounds().extend([[1, 2], [3, 4]])), { sw: { lat: 1, lng: 2 }, ne: { lat: 3, lng: 4 } });
});

test('a box holds a place, or the whole of another box', () => {
  const b = K.latLngBounds([40, -75], [41, -74]);
  assert.equal(b.contains([40.5, -74.5]), true);
  assert.equal(b.contains({ lat: 40.5, lng: -74.5 }), true);
  assert.equal(b.contains(K.latLng(40.5, -74.5)), true);
  assert.equal(b.contains([40, -75]), true, 'a corner is inside');
  assert.equal(b.contains([41, -74]), true);
  assert.equal(b.contains([42, -74.5]), false);
  assert.equal(b.contains([40.5, -73]), false);
  assert.equal(b.contains(K.latLngBounds([40.2, -74.8], [40.8, -74.2])), true);
  assert.equal(b.contains(K.latLngBounds([40.2, -74.8], [42, -74.2])), false, 'a box that sticks out is not held');
  assert.equal(b.contains([[40.2, -74.8], [40.8, -74.2]]), true, 'as plain corners too');
  // a box of no size holds its own one place and nothing else
  const dot = K.latLngBounds([10, 20], [10, 20]);
  assert.equal(dot.contains([10, 20]), true);
  assert.equal(dot.contains([10.000001, 20]), false);
});

test('two boxes meet, or share area', () => {
  const b = K.latLngBounds([40, -75], [41, -74]);
  assert.equal(b.intersects(K.latLngBounds([40.5, -74.5], [42, -73])), true);
  assert.equal(b.intersects(K.latLngBounds([41, -74], [42, -73])), true, 'touching at one corner counts as meeting');
  assert.equal(b.overlaps(K.latLngBounds([41, -74], [42, -73])), false, 'but shares no area');
  assert.equal(b.overlaps(K.latLngBounds([40.5, -74.5], [42, -73])), true);
  assert.equal(b.intersects(K.latLngBounds([42, -73], [43, -72])), false);
  assert.equal(b.intersects([[40.5, -74.5], [42, -73]]), true, 'as plain corners too');
});

test('a box with room around it', () => {
  const b = K.latLngBounds([40, -75], [41, -74]).pad(0.1);
  assert.deepEqual(box(b), { sw: { lat: 39.9, lng: -75.1 }, ne: { lat: 41.1, lng: -73.9 } });
  const none = K.latLngBounds([40, -75], [41, -74]).pad(0);
  assert.deepEqual(box(none), { sw: { lat: 40, lng: -75 }, ne: { lat: 41, lng: -74 } });
  // a box of no size has nothing to grow by, whatever it is padded with
  assert.deepEqual(box(K.latLngBounds([10, 20], [10, 20]).pad(5)), { sw: { lat: 10, lng: 20 }, ne: { lat: 10, lng: 20 } });
  // padded inwards, and never past its own middle
  const inward = K.latLngBounds([40, -75], [41, -74]).pad(-0.25);
  assert.deepEqual(box(inward), { sw: { lat: 40.25, lng: -74.75 }, ne: { lat: 40.75, lng: -74.25 } });
  // and the box it was padded from is left as it was
  const orig = K.latLngBounds([40, -75], [41, -74]);
  orig.pad(1);
  assert.deepEqual(box(orig), { sw: { lat: 40, lng: -75 }, ne: { lat: 41, lng: -74 } });
});

/* ---------------------------------------------------------------- a point in pixels */

test('a point in pixels, and the arithmetic the app does with one', () => {
  assert.deepEqual(xy(K.point(3, 4)), { x: 3, y: 4 });
  assert.deepEqual(xy(K.point([3, 4])), { x: 3, y: 4 });
  assert.deepEqual(xy(K.point({ x: 3, y: 4 })), { x: 3, y: 4 });
  assert.deepEqual(xy(K.point(3.6, -4.4, true)), { x: 4, y: -4 }, 'rounded on the way in when asked for');
  assert.equal(K.point(null), null);
  assert.equal(K.point(undefined), undefined);
  const p = K.point(3, 4);
  assert.equal(K.point(p), p, 'a point that is already one comes straight back');

  assert.deepEqual(xy(p.add([1, 2])), { x: 4, y: 6 });
  assert.deepEqual(xy(p.subtract([1, 2])), { x: 2, y: 2 });
  assert.deepEqual(xy(p.multiplyBy(2)), { x: 6, y: 8 });
  assert.deepEqual(xy(p.divideBy(2)), { x: 1.5, y: 2 });
  assert.deepEqual(xy(p.scaleBy(K.point(2, 3))), { x: 6, y: 12 });
  assert.deepEqual(xy(p.unscaleBy(K.point(2, 4))), { x: 1.5, y: 1 });
  assert.equal(p.distanceTo([0, 0]), 5, 'three and four make five');
  assert.equal(p.equals([3, 4]), true);
  assert.equal(p.equals([3, 5]), false);
  assert.equal(p.contains([1, 1]), true, 'inside the box this point spans around the origin');
  assert.equal(p.contains([-1, -1]), true);
  assert.equal(p.contains([5, 1]), false);
  assert.deepEqual(xy(p), { x: 3, y: 4 }, 'and none of that changed it');
  assert.equal(p.toString(), 'Point(3, 4)');

  // the rounding the tile work does, each way, on both signs of a half
  assert.deepEqual(xy(K.point(2.5, -2.5).round()), { x: 3, y: -2 });
  assert.deepEqual(xy(K.point(2.5, -2.5).floor()), { x: 2, y: -3 });
  assert.deepEqual(xy(K.point(2.5, -2.5).ceil()), { x: 3, y: -2 });
  assert.deepEqual(xy(K.point(2.5, -2.5).trunc()), { x: 2, y: -2 });
  assert.deepEqual(xy(K.point(-0.5, 0.5).round()), { x: -0, y: 1 });
  assert.deepEqual(xy(K.point(1.2, 3.8).clone()), { x: 1.2, y: 3.8 });
});

/* ---------------------------------------------------------------- the projection */

test('a place becomes a pixel of the world, by the slippy-map formula every tile server states', () => {
  // written out again here, with none of the kit's code in the way: the world is 256 px square at zoom 0 and doubles
  // each level, and x and y are the share of it the place falls at
  const slippy = (lat, lng, z) => {
    const n = 256 * Math.pow(2, z), r = lat * Math.PI / 180;
    return { x: (lng + 180) / 360 * n, y: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n };
  };
  const places = [[0, 0], [40.7128, -74.006], [-33.8688, 151.2093], [51.5074, -0.1278], [-54.8019, -68.303], [0, 180], [0, -180]];
  for (const z of [0, 0.5, 1, 3.25, 12, 12.5, 17, 19, 22]) {
    for (const [lat, lng] of places) {
      const got = K.project([lat, lng], z), want = slippy(lat, lng, z);
      nearPx(got.x, want.x, z, `x of ${lat},${lng} at ${z}`);
      nearPx(got.y, want.y, z, `y of ${lat},${lng} at ${z}`);
    }
    assert.equal(K.scale(z), 256 * Math.pow(2, z), 'the world is this many pixels across at ' + z);
  }
  // the corners of the world, which is what every tile address is counted from
  nearPx(K.project([0, -180], 0).x, 0, 0, 'the west edge of the world');
  nearPx(K.project([0, 180], 0).x, 256, 0, 'and its east edge');
  assert.equal(K.project([0, 0], 0).y, 128, 'the equator is halfway down it');
  nearPx(K.project([85.0511287798, -180], 0).y, 0, 0, 'the top of the square world');
  nearPx(K.project([-85.0511287798, 180], 0).y, 256, 0, 'and the bottom');
  // the antimeridian: a place just east of it is at the left edge, not off the right one
  nearPx(K.project([0, -179.9], 1).x, 512 * 0.1 / 360, 1, 'just east of the antimeridian');
  nearPx(K.project([0, 179.9], 1).x, 512 - 512 * 0.1 / 360, 1, 'and just west of it');
});

test('a latitude past the edge of the square world is held at the edge', () => {
  const MAX = 85.0511287798;
  assert.equal(K.MAX_LATITUDE, MAX);
  for (const z of [0, 7, 12.5, 19]) {
    assert.equal(K.project([90, 0], z).y, K.project([MAX, 0], z).y, 'the north pole is the top of the world at ' + z);
    assert.equal(K.project([-90, 0], z).y, K.project([-MAX, 0], z).y, 'and the south pole its bottom');
    assert.equal(K.project([86, 0], z).y, K.project([MAX, 0], z).y, 'as is anything past the clamp');
    assert.ok(K.project([MAX, 0], z).y >= 0, 'and the top is never above the world');
    nearPx(K.project([MAX, 0], z).y, 0, z, 'which is the very top of it');
    nearPx(K.project([-MAX, 0], z).y, K.scale(z), z, 'and the bottom is the very bottom');
  }
  // longitude is not clamped: it runs on past the world's edge, which is how a map that is panned round works
  nearPx(K.project([0, 360], 0).x, K.project([0, 0], 0).x + 256, 0, 'a whole turn east is a whole world further');
  nearPx(K.project([0, -360], 0).x, K.project([0, 0], 0).x - 256, 0, 'and a whole turn west a whole world back');
});

test('a pixel of the world becomes a place again', () => {
  for (const z of [0, 0.5, 3.25, 12, 17, 22]) {
    for (const p of [[0, 0], [40.7128, -74.006], [-33.8688, 151.2093], [1e-7, -1e-7]]) {
      const back = K.unproject(K.project(p, z), z);
      near(back.lat, p[0], 'lat back at ' + z);
      near(back.lng, p[1], 'lng back at ' + z);
    }
    // a place past the clamp comes back as the clamp: the world has no room for it
    near(K.unproject(K.project([90, 10], z), z).lat, K.MAX_LATITUDE, 'the pole comes back as the clamp at ' + z);
  }
  assert.deepEqual(ll(K.unproject([128, 128], 0)), { lat: 0, lng: 0 }, 'the middle of the world');
  near(K.unproject([0, 0], 0).lng, -180, 'its north-west corner');
  near(K.unproject([0, 0], 0).lat, K.MAX_LATITUDE);
  near(K.unproject([256, 256], 0).lng, 180, 'and its south-east one');
  near(K.unproject([256, 256], 0).lat, -K.MAX_LATITUDE);
  // the number of pixels and the zoom it belongs to are the same thing read two ways
  for (const z of [0, 3.25, 12, 22]) near(K.zoomForScale(K.scale(z)), z, 'the zoom ' + K.scale(z) + ' pixels is');
});

test('the projection in meters, which the shape arithmetic reads', () => {
  // Web Mercator on a sphere of 6378137 m: x is the longitude as an arc of it, y the usual log of the tangent
  const R = 6378137, d = Math.PI / 180;
  for (const [lat, lng] of [[0, 0], [40.7128, -74.006], [-33.8688, 151.2093], [85.0511287798, 180]]) {
    const m = K.mercator(K.latLng(lat, lng));
    near(m.x, R * lng * d, 'x in meters of ' + lat + ',' + lng);
    near(m.y, R * Math.log(Math.tan(Math.PI / 4 + lat * d / 2)), 'y in meters of ' + lat + ',' + lng);
    const back = K.unmercator(m);
    near(back.lat, lat, 'lat back');
    near(back.lng, lng, 'lng back');
  }
  assert.equal(K.R_MERC, R);
  assert.equal(K.R_EARTH, 6371000);
  near(K.mercator(K.latLng(90, 0)).y, K.mercator(K.latLng(K.MAX_LATITUDE, 0)).y, 'the pole is held at the clamp here too');
});

/* ---------------------------------------------------------------- the names the switch hands over
 * The ones the app reaches for under the previous library's own names. */

test('a handler already listening is left exactly as it is', () => {
  const o = evented(), seen = [];
  const fn = () => seen.push(1);
  // asked for once and then asked for again: still once, because the second ask changed nothing
  o.once('load', fn);
  o.on('load', fn);
  o.fire('load');
  o.fire('load');
  assert.deepEqual(seen, [1], 'it ran once');
  assert.equal(o.listens('load'), false, 'and is gone');
  // and the other way round: a plain listener asked for again as a once stays a plain listener
  seen.length = 0;
  o.on('move', fn);
  o.once('move', fn);
  o.fire('move');
  o.fire('move');
  assert.deepEqual(seen, [1, 1], 'it keeps running');
});

test('an address is filled in from the values it names', () => {
  assert.equal(K.Util.template('{z}/{x}/{y}.png', { z: 3, x: 1, y: 2 }), '3/1/2.png');
  assert.equal(K.Util.template('https://{s}.tile.example.com/{z}/{x}/{y}{r}.png', { s: 'b', z: 3, x: 1, y: 2, r: '@2x' }),
    'https://b.tile.example.com/3/1/2@2x.png');
  assert.equal(K.Util.template('{a-b}/{c_d}', { 'a-b': 1, c_d: 2 }), '1/2', 'a dash or an underscore in a name');
  assert.equal(K.Util.template('{two words}', { 'two words': 'yes' }), 'yes', 'and a space inside one');
  // a space before the name is not part of it, a space after it is - which is how the library reads one, and the
  // app's own address templates are written without either
  assert.equal(K.Util.template('{ z}', { z: 9 }), '9');
  assert.throws(() => K.Util.template('{z }', { z: 9 }), /No value provided for variable \{z \}/);
  assert.equal(K.Util.template('no names here', {}), 'no names here');
  // a value that is a function is asked for the whole set, which is how a subdomain is chosen
  assert.equal(K.Util.template('{s}/{z}', { s: d => 'sub' + d.z, z: 4 }), 'sub4/4');
  // a name with no value is an error, never an empty string
  assert.throws(() => K.Util.template('{z}/{x}', { z: 1 }), /No value provided for variable \{x\}/);
  // an empty string and a zero are values
  assert.equal(K.Util.template('a{r}b{z}', { r: '', z: 0 }), 'ab0');
  assert.equal(K.template, K.Util.template, 'and it is there under both names');
});

test('the projection under its own name is the same projection', () => {
  const merc = K.Projection.SphericalMercator;
  assert.equal(merc.R, 6378137);
  assert.equal(merc.MAX_LATITUDE, 85.0511287798);
  for (const p of [[0, 0], [40.7128, -74.006], [-33.8688, 151.2093], [85.0511287798, 180], [90, 0]]) {
    const m = merc.project(K.latLng(p));
    assert.equal(m.x, K.mercator(K.latLng(p)).x, 'x of ' + p);
    assert.equal(m.y, K.mercator(K.latLng(p)).y, 'y of ' + p);
    const back = merc.unproject(m);
    near(back.lng, p[1] > 180 ? p[1] - 360 : p[1], 'lng back');
  }
  // what is not here, and why: a box in pixels is a value type the renderer brings with it
  assert.equal(merc.bounds, undefined);
});

/* ---------------------------------------------------------------- thinning a line
 * This decides the geometry a piece of ink is saved with (js/ink.js), so the arithmetic is the library's own, and
 * the shapes below are the ones that find a wrong comparison: a line of nothing, of one point, of points on top of
 * each other, one that doubles back, and one whose middle is exactly the tolerance away. */

test('a line is thinned to the points that carry its shape', () => {
  const P = (x, y) => K.point(x, y);
  const xy = ps => Array.from(ps, p => [p.x, p.y]);
  // no tolerance at all: the same points, in a list of their own
  const three = [P(0, 0), P(1, 1), P(2, 2)];
  assert.deepEqual(xy(K.LineUtil.simplify(three, 0)), [[0, 0], [1, 1], [2, 2]]);
  assert.notEqual(K.LineUtil.simplify(three, 0), three, 'a list of its own, not the one handed over');
  assert.deepEqual(xy(K.LineUtil.simplify([], 1)), []);
  assert.deepEqual(xy(K.LineUtil.simplify([P(5, 5)], 1)), [[5, 5]], 'one point is one point');
  // a straight line keeps only its ends
  const straight = [];
  for (let i = 0; i <= 20; i++) straight.push(P(i, 0));
  assert.deepEqual(xy(K.LineUtil.simplify(straight, 1)), [[0, 0], [20, 0]]);
  // a corner is kept
  assert.deepEqual(xy(K.LineUtil.simplify([P(0, 0), P(5, 0), P(10, 0), P(10, 10)], 1)), [[0, 0], [10, 0], [10, 10]]);
  // points on top of one another collapse, and the last point of the line is always kept
  assert.deepEqual(xy(K.LineUtil.simplify([P(0, 0), P(0, 0), P(0, 0), P(3, 0)], 1)), [[0, 0], [3, 0]]);
  // a middle point exactly the tolerance away is dropped (further than, not as far as)
  assert.deepEqual(xy(K.LineUtil.simplify([P(0, 0), P(5, 1), P(10, 0)], 1)), [[0, 0], [10, 0]]);
  assert.deepEqual(xy(K.LineUtil.simplify([P(0, 0), P(5, 1.01), P(10, 0)], 1)), [[0, 0], [5, 1.01], [10, 0]]);
  // a line that doubles back keeps the point it turns at
  assert.deepEqual(xy(K.LineUtil.simplify([P(0, 0), P(10, 0), P(0, 0)], 1)), [[0, 0], [10, 0], [0, 0]]);
  // the points that come back are the ones handed over, not copies
  const kept = K.LineUtil.simplify([P(0, 0), P(5, 5), P(10, 0)], 1);
  assert.equal(kept[0] instanceof K.Point, true);
  // and the app's own tolerance on its own kind of shape (js/ink.js uses 0.6)
  const jitter = [P(0, 0), P(1, 0.2), P(2, -0.1), P(3, 0.3), P(20, 0)];
  const thinned = K.LineUtil.simplify(jitter, 0.6);
  assert.ok(thinned.length < jitter.length && thinned.length >= 2);
  assert.deepEqual([thinned[0].x, thinned[thinned.length - 1].x], [0, 20], 'the ends are always kept');
});

// Two ties, because ink is drawn on a pixel grid and lands on them: which point the thinning keeps when two are
// exactly as far from the line, and what it does with a point exactly the tolerance from the last one it kept.
// Both decide the geometry a stroke is saved with, so both are the library's choice and not ours.
test('the thinning breaks a tie the way the library breaks it', () => {
  const P = (x, y) => K.point(x, y);
  const xy = ps => Array.from(ps, p => [p.x, p.y]);
  // two middle points the same distance from the chord: the earlier one is kept
  const tie = [P(0, 0), P(5, 3), P(10, 3), P(15, 0)];
  assert.deepEqual(xy(K.LineUtil.simplify(tie, 2.5)), [[0, 0], [5, 3], [15, 0]]);
  // a point exactly the tolerance from the last one kept is not kept (further than, not as far as), and which
  // point that leaves as "the last one kept" changes what comes after it
  const exact = [P(-6, -0.5), P(3, 6), P(3, -1), P(-6, -5.5), P(3, 2.5), P(3, 5), P(-6, -4)];
  assert.deepEqual(xy(K.LineUtil.simplify(exact, 2.5)),
    [[-6, -0.5], [3, 6], [3, -1], [-6, -5.5], [3, 2.5], [-6, -4]]);
  // the same two points a hair further apart, and the later one is kept instead
  const over = [P(-6, -0.5), P(3, 6), P(3, -1), P(-6, -5.5), P(3, 2.49), P(3, 5), P(-6, -4)];
  assert.deepEqual(xy(K.LineUtil.simplify(over, 2.5)),
    [[-6, -0.5], [3, 6], [3, -1], [-6, -5.5], [3, 5], [-6, -4]]);
});
