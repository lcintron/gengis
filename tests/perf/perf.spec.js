// What the app costs to draw, measured in a real browser. Run with: npm run perf (never part of `npm test` or of the
// end-to-end suite - it measures, it does not check, and a number from a build machine means nothing).
//
// Why: the map library is being replaced, and the only way to know whether the new one draws a worked-on map as
// quickly is to have the old one's numbers from the same computer, the same window and the same drawings. Each
// scenario runs three times; the median is what is kept and the three runs are written down beside it, so that a
// reader can see how far apart they were before reading anything into a difference.
//
// Every run lands in tests/perf/results/ (not committed). GENGIS_PERF_BASELINE=1 also writes it to
// tests/perf/baseline/<engine>-<version>-<label>.json, which is committed: the reference this machine is measured
// against later. The label comes from GENGIS_PERF_LABEL (default "dev"), so one machine can keep a run per browser.
// Where a baseline for the same label is already there, the run prints both and the ratio.
//
// A measurement is only worth as much as the frames it was taken from: a page the browser thinks is hidden gets a
// few animation frames a second instead of sixty, which would make every number here a work of fiction. So the
// first case asks the browser whether the page is visible and times an idle second before anything else is measured,
// and that check is written into the results.
//
// The map is reached through MB.test (js/testhooks.js) as every spec does, so these scenarios run against the next
// engine unchanged.
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { start, at, click, drag, tool, still } = require('../e2e/support/app');
const make = require('./make');

const LABEL = process.env.GENGIS_PERF_LABEL || 'dev';
const RUNS = 3;
const DIR = __dirname;
const feed = (page, p) => new URL(page.url()).origin + p;
const RECEIVER = '/__perf/aircraft.json';

const results = { label: LABEL, engine: null, version: null, browser: null, ran: new Date().toISOString(), frameCheck: null, scenarios: {} };

/* ---------- the numbers ---------- */
const sorted = xs => xs.slice().sort((a, b) => a - b);
const median = xs => { const s = sorted(xs); const i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const pct = (xs, p) => sorted(xs)[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const round = v => Math.round(v * 100) / 100;

// One scenario's three runs: the median is what is kept, with the runs themselves and how far apart they were.
function keep(name, runs, note) {
  const values = runs.map(r => (typeof r === 'number' ? r : r.ms));
  const out = { ms: round(median(values)), runs: values.map(round), spread: round(Math.max(...values) - Math.min(...values)), note };
  if (typeof runs[0] === 'object') {
    out.frames = {
      medianMs: round(median(runs.map(r => r.medianMs))),
      p95Ms: round(median(runs.map(r => r.p95Ms))),
      over33: Math.round(median(runs.map(r => r.over33))),
      counted: Math.round(median(runs.map(r => r.counted)))
    };
    out.frameRuns = runs.map(r => ({ medianMs: round(r.medianMs), p95Ms: round(r.p95Ms), over33: r.over33, counted: r.counted }));
  }
  results.scenarios[name] = out;
  console.log(`  ${name}: ${out.ms} ms (runs ${out.runs.join(', ')})` + (out.frames ? ` · frames median ${out.frames.medianMs} ms, 95th ${out.frames.p95Ms} ms, over 33 ms: ${out.frames.over33}` : ''));
  return out;
}
const three = async fn => { const out = []; for (let i = 0; i < RUNS; i++) out.push(await fn(i)); return out; };

/* ---------- the page's own measurements ---------- */

// Each of these is "done" when the work is done and the browser has drawn two frames after it, which is what the
// plan asks for. (Each is written out on its own rather than wrapped in one helper: the page's own policy allows no
// code to be built from a string, so nothing here may be handed to the page as one.)
const loadMs = (page, project) => page.evaluate(async p => {
  const t0 = performance.now();
  MB.loadProject(p);
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  return performance.now() - t0;
}, project);
const undoMs = page => page.evaluate(async () => {
  const t0 = performance.now();
  MB.undo();
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  return performance.now() - t0;
});
const redoMs = page => page.evaluate(async () => {
  const t0 = performance.now();
  MB.redo();
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  return performance.now() - t0;
});

// Frame times recorded in the page while something is done to it.
const watchFrames = page => page.evaluate(() => {
  window.perfFrames = [];
  window.perfRecording = true;
  let last = performance.now();
  const tick = now => { window.perfFrames.push(now - last); last = now; if (window.perfRecording) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
});
// What they were, with the first one dropped: it measures from the call to the first frame, not between two frames.
async function framesSince(page, ms) {
  const times = await page.evaluate(() => { window.perfRecording = false; return window.perfFrames.slice(1); });
  expect(times.length, 'the page drew frames while it was being measured').toBeGreaterThan(5);
  return { ms, medianMs: median(times), p95Ms: pct(times, 0.95), over33: times.filter(t => t > 33).length, counted: times.length };
}
// Something done to the page with its frames recorded around it.
async function whileWatching(page, what) {
  await watchFrames(page);
  const t0 = Date.now();
  await what();
  return framesSince(page, Date.now() - t0);
}

/* ---------- the app, on a project of n objects ---------- */
async function app(page) {
  await start(page, { tiles: true });
  results.engine = results.engine || await page.evaluate(() => MB.test.engine);
  results.version = results.version || await page.evaluate(() => MB.APP.version);
  results.browser = results.browser || await page.evaluate(() => navigator.userAgent);
}
async function loadFresh(page, project) {
  await page.evaluate(() => MB.newProject());
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  return loadMs(page, project);
}
const objects = page => page.evaluate(() => MB.test.objects());

const P2000 = make.project(2000);
const P10000 = make.project(10000);

test.beforeAll(() => { console.log(`\nGenGIS performance, label "${LABEL}" (${RUNS} runs each, the median kept)\n`); });

test.afterAll(() => {
  const name = `${results.engine}-${results.version}-${LABEL}`;
  fs.mkdirSync(path.join(DIR, 'results'), { recursive: true });
  const stamp = results.ran.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(DIR, 'results', `${name}-${stamp}.json`), JSON.stringify(results, null, 2) + '\n');
  if (process.env.GENGIS_PERF_BASELINE) {
    fs.mkdirSync(path.join(DIR, 'baseline'), { recursive: true });
    fs.writeFileSync(path.join(DIR, 'baseline', name + '.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(`\nWritten as the baseline: tests/perf/baseline/${name}.json`);
  }
  const was = path.join(DIR, 'baseline', name + '.json');
  if (fs.existsSync(was) && !process.env.GENGIS_PERF_BASELINE) {
    const before = JSON.parse(fs.readFileSync(was, 'utf8'));
    console.log(`\nAgainst the baseline (${before.ran}):`);
    for (const key of Object.keys(results.scenarios)) {
      const a = before.scenarios[key], b = results.scenarios[key];
      if (!a) continue;
      console.log(`  ${key}: ${a.ms} ms -> ${b.ms} ms (x${round(b.ms / a.ms)})`);
    }
  }
  console.log(`\nResults: tests/perf/results/${name}-${stamp}.json\n`);
});

test('the frames this machine is being measured on', async ({ page }) => {
  await app(page);
  const visibility = await page.evaluate(() => document.visibilityState);
  // An idle second and a half: nothing is happening on the page, so these are the frames the display itself gives.
  const idle = await page.evaluate(() => new Promise(done => {
    const times = [];
    let last = performance.now();
    const tick = now => { times.push(now - last); last = now; if (times.length < 90) requestAnimationFrame(tick); else done(times.slice(1)); };
    requestAnimationFrame(tick);
  }));
  const idleMs = median(idle);
  results.frameCheck = { visibility, idleMedianMs: round(idleMs), idleFps: Math.round(1000 / idleMs), counted: idle.length };
  console.log(`  frames: ${results.frameCheck.idleFps} fps idle, page ${visibility}`);
  // A hidden page is given a handful of animation frames a second instead of the display's own: every frame time
  // below would be that throttle and nothing else, so a run like that is a failure, not a slow machine.
  expect(visibility, 'the page is visible: a hidden one has its animation frames throttled').toBe('visible');
  expect(idleMs, `an idle page reaches the display's frame rate (${round(idleMs)} ms a frame)`).toBeLessThan(20);
});

test('loading a project', async ({ page }) => {
  await app(page);
  keep('load-2000', await three(() => loadFresh(page, P2000)), '2,000 objects, until two frames have passed');
  expect(await objects(page), 'all 2,000 are on the map').toBe(2000);
  keep('load-10000', await three(() => loadFresh(page, P10000)), '10,000 objects, until two frames have passed');
  expect(await objects(page), 'and all 10,000').toBe(10000);
});

test('undo and redo rebuild the drawing', async ({ page }) => {
  await app(page);
  await loadFresh(page, P2000);
  // One object added, so there is a step to take back: undo and redo each rebuild the whole project from its JSON.
  await page.evaluate(() => { MB.restoreFeature({ type: 'marker', latlng: [40.01, -100.01], style: MB.deepClone(MB.currentStyle) }); MB.commit('perf'); });
  expect(await page.evaluate(() => MB.canUndo()), 'there is a step to take back').toBe(true);
  keep('undo-2000', await three(async () => {
    const ms = await undoMs(page);
    await redoMs(page); // put it back for the next run
    return ms;
  }), 'one undo of a 2,000-object project');
  keep('redo-2000', await three(async () => {
    await undoMs(page);
    return redoMs(page);
  }), 'one redo of a 2,000-object project');
});

test('panning and zooming a 2,000-object project', async ({ page }) => {
  await app(page);
  await loadFresh(page, P2000);
  keep('pan-2000', await three(() => whileWatching(page, () => drag(page, { x: 800, y: 400 }, { x: 200, y: 400 }, { steps: 60 }))),
    'a 600 px drag in 60 steps');
  keep('zoom-2000', await three(() => whileWatching(page, async () => {
    const q = await at(page, { x: 475, y: 375 });
    await page.mouse.move(q.x, q.y);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -120);
    await still(page);
  })), 'eight wheel notches in');
});

test('500 aircraft', async ({ page }) => {
  await app(page);
  const list = make.aircraft(500);
  await page.route(feed(page, RECEIVER), route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ now: Date.now() / 1000, aircraft: list })
  }));
  await page.locator('.tabs button[data-tab="data"]').click();
  const item = page.locator('[data-adsb="dump1090"]');
  await item.locator('.adsb-url').fill(feed(page, RECEIVER));
  await item.locator('.adsb-url').press('Enter');
  await expect(item.locator('input[data-act="adsb-toggle"]'), 'the receiver is on').toBeChecked();
  await expect.poll(() => page.locator('#map .mb-ac').count(), { message: 'the aircraft are drawn', timeout: 30000 }).toBeGreaterThan(400);

  keep('aircraft-idle', await three(() => whileWatching(page, () => page.evaluate(() => new Promise(r => setTimeout(r, 5000))))),
    '500 aircraft on the map, five seconds of nothing else');
  keep('aircraft-pan', await three(() => whileWatching(page, () => drag(page, { x: 800, y: 400 }, { x: 200, y: 400 }, { steps: 60 }))),
    '500 aircraft, a 600 px drag in 60 steps');
  keep('aircraft-render', await three(() => page.evaluate(async () => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) MB.adsb.render();
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return (performance.now() - t0) / 10;
  })), 'one of ten redraws of the whole feed');
});

test('dragging a vertex of a 500-vertex outline', async ({ page }) => {
  await app(page);
  const id = await page.evaluate(f => MB.restoreFeature(f).mb.id, make.bigPolygon(500));
  await page.evaluate(() => MB.commit('perf'));
  await tool(page, 'select');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), id));
  await page.waitForFunction(i => MB.selected && MB.selected.mb.id === i, id);

  keep('vertex-500', await three(async () => {
    const v = (await page.evaluate(i => MB.test.vertices(i), id))[1];
    const out = await whileWatching(page, () => drag(page, v, { x: v.x + 80, y: v.y + 40 }, { steps: 40 }));
    await page.evaluate(() => MB.undo()); // the outline back as it was, for the next run
    return out;
  }), 'one vertex of 500 dragged 80 px in 40 steps');
});
