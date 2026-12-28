// Shared ground for the end-to-end specs: starting the app on an empty project, real pointer input on the map, and
// the few questions every spec asks about the project. No spec (and nothing here outside MB.test) names the map
// library: what the library answers is asked through MB.test (js/testhooks.js), so the same specs run against the
// next engine. (Run with: npm run e2e)
'use strict';
const { expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const PENDING = require('../pending');

// A 1x1 PNG, green at half opacity: what a tile request is answered with when a spec asks for tiles. It is not
// transparent, and it is a color nothing else here draws in, because it is the base map in those specs:
// export.spec.js reads the exported picture against the color this tile makes over #map's own background, which is
// how it tells a picture with the base map in it from one without.
const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const looksLikeTile = url => /\.(png|jpe?g|webp)(\?|$)/i.test(url) || /\/tile\//i.test(url) || /[?&]service=wms/i.test(url);

/* ---------------------------------------------------------------- the cases the port has not reached yet
 * tests/e2e/pending.js lists the cases the app cannot pass while the map engine is being replaced. A listed case is
 * skipped, with its area as the reason. With GENGIS_PENDING=audit it is run and expected to fail instead, so that
 * the list cannot quietly hold a case that has started passing: a listed case that passes fails the run, and so
 * does an entry that matches no case the run went through (a stale entry).
 *
 * Why a hook per spec and not a fixture: a fixture would have to be added to the `test` object, and each spec
 * imports that straight from @playwright/test. A beforeEach is the one thing that runs for every case of a spec in
 * every project - so every spec calls pending(test), guard(test) does it for the specs that call that, and
 * tests/parity.test.js holds every spec to one of the two.
 *
 * A listed case that runs out of time has still not passed, and the audit takes it as that. Playwright counts
 * "timed out" as neither the expected failure nor a pass, so the hook below marks that outcome as the expected one
 * and prints a line naming the case: an unported area often makes a case wait for something that never comes (a
 * tool that never arms, a handle that is never drawn), and failing the whole audit over how the case died told
 * nobody anything the line does not. What the audit is really for is the opposite case - a listed case that
 * passes - and that still fails the run.
 *
 * In audit mode a listed case also gets a shorter budget than the project's: a case that is going to hang should
 * cost the run seconds, not a minute, and one that passes takes a few seconds at most.
 */
const AUDIT = process.env.GENGIS_PENDING === 'audit';
// What a listed case gets in audit mode, where the question is only whether it still fails (ms).
const AUDIT_TIMEOUT = 15000;
const E2E_DIR = path.join(__dirname, '..');
// The spec file as the list names it, and the case's title with any describe titles in front of it.
const specOf = info => path.relative(E2E_DIR, info.file).split(path.sep).join('/');
const titleOf = info => info.titlePath.slice(1).join(' > ');
const matches = (entry, spec, title) => entry[0] === spec &&
  (entry[1] instanceof RegExp ? entry[1].test(title) : entry[1] === title);
const entryFor = info => {
  const spec = specOf(info), title = titleOf(info);
  return PENDING.ENTRIES.findIndex(e => matches(e, spec, title));
};

// What a run went through, for the stale-entry check after it: the spec files it ran and the entries it matched.
// It is written under Playwright's own output directory, which Playwright empties at the start of every run, so one
// run never reads another's - and because the file says which spec files ran, a run of part of the suite only ever
// checks the entries of the specs it covered.
const recordFile = outputDir => path.join(outputDir, 'pending-run.txt');
function record(outputDir, line) {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.appendFileSync(recordFile(outputDir), line + '\n');
}

function pending(test) {
  if (!PENDING.ENTRIES.length) return; // nothing is listed: no case is touched at all
  test.beforeEach(() => {
    const info = test.info();
    record(info.project.outputDir, 'ran ' + specOf(info));
    const i = entryFor(info);
    if (i < 0) return;
    const area = PENDING.ENTRIES[i][2];
    record(info.project.outputDir, 'matched ' + i);
    if (!AUDIT) { test.skip(true, `not ported yet: ${area} (tests/e2e/pending.js)`); return; }
    test.fail(true, `not ported yet: ${area} (tests/e2e/pending.js, audited: it must still fail)`);
    if (info.timeout > AUDIT_TIMEOUT) test.setTimeout(AUDIT_TIMEOUT);
  });
  test.afterEach(() => {
    const info = test.info();
    if (!AUDIT || info.status !== 'timedOut' || entryFor(info) < 0) return;
    // Still not passing, which is all the audit asked: the outcome is the expected one, and the run says which
    // case it was so that a hang for some other reason is still in front of a reader.
    info.expectedStatus = 'timedOut';
    console.log('tests/e2e/pending.js: ' + specOf(info) + ' | ' + titleOf(info) +
      ' ran out of time rather than failing outright. Still not passing, so the entry stands.');
  });
}

// The stale-entry check, run once after the whole run (tests/e2e/support/pending-run.js, from playwright.config.js).
// An entry that matched no case in a spec file the run really ran is an entry for a case that has been renamed,
// removed or has already been ported: the list can only shrink, so it is a failure of the run and not a note.
function checkPendingRun(outputDir) {
  if (!PENDING.ENTRIES.length) return;
  const file = recordFile(outputDir);
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  const ran = new Set(), matched = new Set();
  for (const line of lines) {
    if (line.startsWith('ran ')) ran.add(line.slice(4));
    else if (line.startsWith('matched ')) matched.add(+line.slice(8));
  }
  const stale = [], unchecked = [];
  PENDING.ENTRIES.forEach((e, i) => {
    if (matched.has(i)) return;
    (ran.has(e[0]) ? stale : unchecked).push(`${e[0]} | ${e[1]} | ${e[2]}`);
  });
  const entries = n => n + (n === 1 ? ' entry' : ' entries');
  if (unchecked.length) {
    console.log('tests/e2e/pending.js: ' + entries(unchecked.length) + ' left unchecked, in spec files this run did ' +
      'not go through:\n  ' + unchecked.join('\n  '));
  }
  if (stale.length) {
    throw new Error('tests/e2e/pending.js holds ' + entries(stale.length) + ' with no case to match, in spec files ' +
      'this run went through:\n  ' + stale.join('\n  ') + '\nA renamed, removed or ported case leaves nothing to ' +
      'park: take the entry off the list.');
  }
}

// Anything the page throws is a failure of the test that was running (a handler that runs while the map is taking a
// layer off, say, shows up here and nowhere else).
function guard(test) {
  pending(test); // first: a listed case is then skipped before a page is ever opened for it
  let raised = [];
  test.beforeEach(({ page }) => {
    raised = [];
    page.on('pageerror', e => raised.push(String(e && e.message ? e.message : e)));
  });
  test.afterEach(() => {
    // read and cleared in one go: a case that pending() skipped never reached the beforeEach above, so what is left
    // here from the case before it must not be laid at its door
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

module.exports = { guard, pending, checkPendingRun, start, blockOutside, LOCAL, at, click, dblclick, rightClick, drag, touchDrag, tool, features, selected, steps, addFeature, near, still, view, TILE_PNG };
