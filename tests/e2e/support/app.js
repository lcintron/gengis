// Shared ground for the end-to-end specs: starting the app on an empty project, real pointer input on the map, and
// the few questions every spec asks about the project. No spec (and nothing here outside MB.test) names the map
// library: what the library answers is asked through MB.test (js/testhooks.js), so the same specs run against the
// next engine. (Run with: npm run e2e)
'use strict';
const { expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

// A 1x1 PNG, green at half opacity: what a tile request is answered with when a spec asks for tiles. It is not
// transparent, and it is a color nothing else here draws in, because it is the base map in those specs:
// export.spec.js reads the exported picture against the color this tile makes over #map's own background, which is
// how it tells a picture with the base map in it from one without.
const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const looksLikeTile = url => /\.(png|jpe?g|webp)(\?|$)/i.test(url) || /\/tile\//i.test(url) || /[?&]service=wms/i.test(url);

// Anything the page throws is a failure of the test that was running (a handler that runs while the map is taking a
// layer off, say, shows up here and nowhere else).
function guard(test) {
  let raised = [];
  test.beforeEach(({ page }) => {
    raised = [];
    page.on('pageerror', e => raised.push(String(e && e.message ? e.message : e)));
  });
  test.afterEach(() => {
    // read and cleared in one go: a case that was skipped never reached the beforeEach above, so what is left here
    // from the case before it must not be laid at its door
    const was = raised;
    raised = [];
    expect(was, 'the page raised nothing').toEqual([]);
  });
}

// This machine, and only this machine, host by host and nothing like them: the app's own server (localhost), the
// loopback address the suite's own tile server listens on, and the two names the sw-installed project serves the app
// and its tiles under, where a spec needs a host that is not localhost (the service worker treats localhost as a
// development host). Named exactly, because in the other projects the browser is not told to resolve a made-up name
// here, and a pattern that let one through would send a real lookup out of this machine.
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|app\.test|tiles\.test)(:\d+)?(\/|$)/i;

// Nothing outside the app is fetched: every request that does not go to the server under test is blocked.
// opts.tiles answers tile requests with a 1x1 PNG instead of blocking them. start() does this before it opens the
// app; a spec that has to open an address of its own (the URL parameters) blocks the outside first and then goes
// there itself.
async function blockOutside(page, opts) {
  opts = opts || {};
  await page.route(url => !LOCAL.test(url.href), route => {
    if (opts.tiles && looksLikeTile(route.request().url())) {
      // never cached: a spec that watches what the map asks for must see every request, not a browser's own copy
      return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: TILE_PNG });
    }
    return route.abort();
  });
}

// The app on an empty project, at a fixed place and zoom so that pixels mean the same thing in every run.
async function start(page, opts) {
  await blockOutside(page, opts);
  await page.goto('/');
  // MB.test.ready() also waits for the splash to let the pointer through: the raw mouse helpers below click where
  // they are told, with no check of their own that anything there can be reached.
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.evaluate(() => { MB.newProject(); });
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await page.waitForFunction(() => MB.test.view().zoom === 14);
}

// The map has arrived where it was going (a zoom animation, the glide a drag leaves behind). Two frames first: a
// zoom asked for by the click that just happened only starts on the next frame, and a map that has not started yet
// reads as a map that has arrived.
async function still(page) {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForFunction(() => !MB.test.moving());
}
// Where the map is looking: { lat, lng, zoom }.
const view = page => page.evaluate(() => MB.test.view());

// Points are given relative to #map; x 250-700 and y 200-500 is clear of the toolbar, the tool hint and the panel.
async function at(page, p) {
  const box = await page.locator('#map').boundingBox();
  return { x: box.x + p.x, y: box.y + p.y };
}

async function click(page, p, opts) {
  const q = await at(page, p);
  await page.mouse.click(q.x, q.y, opts);
}
async function dblclick(page, p) {
  const q = await at(page, p);
  await page.mouse.dblclick(q.x, q.y);
}
async function rightClick(page, p) {
  const q = await at(page, p);
  await page.mouse.click(q.x, q.y, { button: 'right' });
}
// A press, a move in steps and a release, with any modifier keys held for the whole drag.
async function drag(page, from, to, opts) {
  opts = opts || {};
  const mods = opts.modifiers || [];
  const a = await at(page, from), b = await at(page, to);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: opts.steps || 12 });
  await page.mouse.up();
  for (const m of mods) await page.keyboard.up(m);
}

// A finger's (or a stylus's) drag: the pointer events the app listens for, which Playwright's mouse never sends.
async function touchDrag(page, from, to, type) {
  const box = await page.locator('#map').boundingBox();
  await page.evaluate(([b, a, z, kind]) => {
    const el = document.getElementById('map');
    const fire = (t, x, y) => el.dispatchEvent(new PointerEvent(t, {
      bubbles: true, cancelable: true, composed: true,
      pointerId: 7, pointerType: kind || 'touch', isPrimary: true, button: 0, buttons: t === 'pointerup' ? 0 : 1,
      clientX: b.x + x, clientY: b.y + y
    }));
    fire('pointerdown', a.x, a.y);
    for (let i = 1; i <= 8; i++) fire('pointermove', a.x + (z.x - a.x) * i / 8, a.y + (z.y - a.y) * i / 8);
    fire('pointerup', z.x, z.y);
  }, [{ x: box.x, y: box.y }, from, to, type]);
}

// The tool, by its toolbar button where it has one of its own (Polygon and Rectangle open a menu instead).
const MENU_TOOLS = ['polygon', 'shape', 'rectangle'];
async function tool(page, name) {
  if (await page.evaluate(() => MB.tools.current) === name) return;
  if (!MENU_TOOLS.includes(name) && await page.locator(`#toolbar [data-tool="${name}"]`).count()) {
    await page.locator(`#toolbar [data-tool="${name}"]`).click();
  } else await page.evaluate(n => MB.tools.set(n), name);
  await page.waitForFunction(n => MB.tools.current === n, name);
}

// The objects of the project as it would be saved, the selection, and how many undo steps there are.
const features = page => page.evaluate(() => MB.serializeProject().features);
const selected = page => page.evaluate(() => (MB.selected ? { id: MB.selected.mb.id, type: MB.selected.mb.type, name: MB.selected.mb.name } : null));
const steps = page => page.evaluate(() => MB.history.undo.length);

// An object made from where it is on screen: points are pixels relative to #map (`points` for a line or shape, `at`
// for a point object). Returns its id. The app's own restore, so a spec can set up a case without drawing it.
function addFeature(page, spec) {
  return page.evaluate(s => {
    const toLL = p => { const ll = MB.test.toLatLng(p.x, p.y); return [ll.lat, ll.lng]; };
    const d = Object.assign({ style: MB.deepClone(MB.currentStyle) }, s);
    delete d.points; delete d.at;
    if (s.points) d.latlngs = (s.type === 'polygon' || s.type === 'rectangle' || s.type === 'measure-area') ? [s.points.map(toLL)] : s.points.map(toLL);
    if (s.at) d.latlng = toLL(s.at);
    const f = MB.restoreFeature(d);
    MB.commit('add ' + d.type);
    return f.mb.id;
  }, spec);
}

// Two points within px of each other.
const near = (a, b, px) => !!a && !!b && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px;

module.exports = { guard, start, blockOutside, LOCAL, at, click, dblclick, rightClick, drag, touchDrag, tool, features, selected, steps, addFeature, near, still, view, TILE_PNG };
