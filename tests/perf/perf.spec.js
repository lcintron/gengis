// What the app costs to draw, measured in a real browser. Run with: npm run perf (never part of `npm test` or of the
// end-to-end suite - it measures, it does not check, and a number from a build machine means nothing).
//
// Why: the map library is being replaced, and the only way to know whether the new one draws a worked-on map as
// quickly is to have the old one's numbers from the same computer, the same window and the same drawings.
//
// How a number here is made, and what it is worth:
// - Every scenario states its workload and fails if the app is not showing it. A pan over an empty view or a drag
//   that moved nothing is a measurement of nothing, and a fast number from one is worse than no number at all, so
//   each run puts the view back first and then says what is on screen.
// - Each scenario is run once to warm up (that run is thrown away) and then three times; the median is kept and the
//   three runs are written down beside it, so a reader can see how far apart they were before reading anything into
//   a difference.
// - The cases run in order in one browser, and a scenario's numbers depend on what ran before it, so only a whole
//   run compares with another whole run. Nothing is written unless every scenario ran.
// - A measurement is only worth as much as the frames it was taken from: a page the browser thinks is hidden gets a
//   few animation frames a second instead of sixty, which would make every number here a work of fiction. The first
//   case asks the browser whether the page is visible and times an idle second and a half, and the whole run stops
//   if that check fails.
// - Not every scenario can show every difference, and each run says which of its own are which:
//   * at the display's floor - the map is already drawing as fast as the screen will take it, so only a slowdown can
//     show (on this machine: the idle aircraft, the aircraft pan and the vertex drag);
//   * noisy - the scenario's own three runs are further apart than half of a difference worth acting on, so one of
//     that size cannot be told from the scenario measuring itself twice (on this machine: the aircraft redraw, which
//     is under a millisecond, and the redo and the zoom when the machine is busy).
//   Both are worked out from the numbers rather than written down here, printed at the end of a run, and kept in the
//   results file, so the caveats travel with the figures instead of living in somebody's head.
// - A frame time is not a continuous quantity (see framesSince below), so what is compared between two runs is the
//   mean frame time and the share of frames that took more than one display interval, never a median or a 95th
//   percentile - and a ratio is only ever printed where the two runs' own spreads do not overlap at all.
//
// Every run lands in tests/perf/results/ (not committed). GENGIS_PERF_BASELINE=1 also writes it to
// tests/perf/baseline/<engine>-<label>.json, which is committed: the reference this machine is measured against
// later (GENGIS_PERF_REPLACE=1 as well to write over one that is already there). GENGIS_PERF_LABEL names the run
// (default "dev"), so one machine can keep a run per browser; GENGIS_PERF_AGAINST names the baseline file to compare
// with, so a run of the next engine can be read against this one.
//
// The map is reached through MB.test (js/testhooks.js) as every spec is, so these scenarios run against the next
// engine unchanged; tests/parity.test.js holds this file to that.
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { start, at, click, drag, tool, still, view } = require('../e2e/support/app');
const make = require('./make');

// One browser, in order: a scenario's numbers depend on what ran before it, and a failed check must stop the rest
// rather than have Playwright start a fresh worker and record half a run.
test.describe.configure({ mode: 'serial' });

const LABEL = process.env.GENGIS_PERF_LABEL || 'dev';
const WARMUPS = 1, RUNS = 3;
const DIR = __dirname;
const RECEIVER = '/__perf/aircraft.json';
const feed = (page, p) => new URL(page.url()).origin + p;

// Every scenario this run is meant to produce. Nothing is written unless all of them did.
const WANTED = ['load-2000', 'load-10000', 'undo-2000', 'redo-2000', 'pan-2000', 'zoom-2000',
  'aircraft-idle', 'aircraft-pan', 'aircraft-render', 'vertex-500'];

const results = { label: LABEL, engine: null, version: null, commit: null, browser: null, webgl: null,
  ran: new Date().toISOString(), frameCheck: null, scenarios: {} };

/* ---------- the numbers ---------- */
const sorted = xs => xs.slice().sort((a, b) => a - b);
const median = xs => { const s = sorted(xs); const i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const pct = (xs, p) => sorted(xs)[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const round = v => Math.round(v * 100) / 100;

// One scenario's runs: every run of every figure is kept, because what a difference between two runs is worth can
// only be read against how far this run's own three were apart. The median is the figure quoted; "compared" names
// the one a later run is read against (the mean frame time and the share of frames over one interval for the frame
// scenarios, the milliseconds for the rest), and the milliseconds of a frame scenario are only how long it took end
// to end, Playwright's own round trips included - never the measurement.
// A scenario whose frames are all one interval long is at the display's floor: the map is drawing as fast as the
// screen will take it, so a later run can only show a slowdown there, never an improvement. That is worked out from
// the numbers and written down, so the caveat travels with the file.
const spreadOf = xs => round(Math.max(...xs) - Math.min(...xs));
const shareOf = xs => round(median(xs) * 100);
// How far a set of runs is apart, as a share of what they say: a scenario's own noise.
const varies = xs => round((Math.max(...xs) - Math.min(...xs)) / Math.max(1e-9, median(xs)) * 100);
function keep(name, runs, note) {
  const values = runs.map(r => (typeof r === 'number' ? r : r.ms));
  const out = { ms: round(median(values)), runs: values.map(round), spread: spreadOf(values), note };
  if (typeof runs[0] === 'object') {
    const per = what => runs.map(r => r[what]);
    out.measured = 'frames';
    out.compared = ['meanMs', 'overIntervalPct'];
    out.frames = {
      meanMs: round(median(per('meanMs'))),
      overIntervalPct: shareOf(per('overInterval')),
      intervalMs: round(median(per('intervalMs'))),
      medianMs: round(median(per('medianMs'))),
      p95Ms: round(median(per('p95Ms'))),
      over33: Math.round(median(per('over33'))),
      counted: Math.round(median(per('counted')))
    };
    out.frameRuns = runs.map(r => ({ meanMs: round(r.meanMs), overIntervalPct: round(r.overInterval * 100),
      intervalMs: round(r.intervalMs), medianMs: round(r.medianMs), p95Ms: round(r.p95Ms), over33: r.over33, counted: r.counted }));
    out.workload = runs.map(r => r.workload);
    // At the floor: the mean frame is within a tenth of one interval of the interval itself, in every run.
    out.atTheDisplaysFloor = runs.every(r => r.meanMs < r.intervalMs * 1.1);
    out.variesByPct = varies(out.frameRuns.map(r => r.meanMs));
  } else {
    out.measured = 'ms';
    out.compared = ['ms'];
    out.variesByPct = varies(out.runs);
  }
  // Noisy: this scenario's own three runs are further apart than half of the smallest difference anyone would act on
  // (1.3x), so a difference of that size cannot be told from the scenario measuring itself twice.
  out.noisy = out.variesByPct > 15;
  console.log(`  ${name}: ` + (out.frames
    ? `mean frame ${out.frames.meanMs} ms (runs ${out.frameRuns.map(r => r.meanMs).join(', ')}), ` +
      `over one interval ${out.frames.overIntervalPct}% (runs ${out.frameRuns.map(r => r.overIntervalPct).join(', ')}), ` +
      `interval ${out.frames.intervalMs} ms, median ${out.frames.medianMs}, 95th ${out.frames.p95Ms}, ${out.frames.counted} frames` +
      (out.atTheDisplaysFloor ? ' - at the display\'s floor' : '')
    : `${out.ms} ms (runs ${out.runs.join(', ')})`) +
    (out.noisy ? ` - noisy: its own runs vary by ${out.variesByPct}%` : ''));
  results.scenarios[name] = out;
  return out;
}
// A warm-up run that is thrown away, then the runs that count.
async function runs(fn) {
  for (let i = 0; i < WARMUPS; i++) await fn(-1);
  const out = [];
  for (let i = 0; i < RUNS; i++) out.push(await fn(i));
  return out;
}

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

// Frame times recorded in the page while something is done to it. Each recording carries a token of its own: a
// recording that has been stopped still has one animation frame on its way, and without the token that frame would
// go on calling for the next one and count its frames into whatever is recorded afterwards.
const watchFrames = page => page.evaluate(() => {
  const token = (window.perfToken = (window.perfToken || 0) + 1);
  window.perfFrames = [];
  let last = performance.now();
  const tick = now => {
    if (window.perfToken !== token) return; // a later recording has taken over: this loop ends here
    window.perfFrames.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return token;
});
// What they were, with the first one dropped: it measures from the call to the first frame, not between two frames.
//
// A frame time is not a continuous quantity: the display hands out frames at its own interval (16.7 ms at 60 Hz),
// and a frame that misses one waits for the next, so the times come in whole intervals - 18, 36, 54 and no values in
// between. A median or a 95th percentile of those can only land on one of the steps, so one frame more or less moves
// it by a whole step and reads as "x2" when nothing has changed. The figures that do move smoothly, and that are
// what this spec compares, are the mean (every frame counts towards it) and the share of frames that took more than
// one interval. The interval itself is measured per recording from the fast end of its own frames, so that a
// display which changes its rate mid-run (this machine's does, between 17.9 and 16.7 ms) shows rather than hides.
async function framesSince(page, token, ms) {
  const times = await page.evaluate(t => {
    if (window.perfToken !== t) throw new Error('another recording took over while this one was running');
    window.perfToken++; // the loop above stops at its next frame
    return window.perfFrames.slice(1);
  }, token);
  expect(times.length, 'the page drew frames while it was being measured').toBeGreaterThan(5);
  const intervalMs = pct(times, 0.1); // the fast end: a frame that waited for nothing is one interval
  return {
    ms,
    intervalMs,
    meanMs: times.reduce((a, b) => a + b, 0) / times.length,
    overInterval: times.filter(t => t > intervalMs * 1.5).length / times.length,
    medianMs: median(times),
    p95Ms: pct(times, 0.95),
    over33: times.filter(t => t > 33).length,
    counted: times.length
  };
}
// Something done to the page with its frames recorded around it.
async function whileWatching(page, what) {
  const token = await watchFrames(page);
  const t0 = Date.now();
  await what();
  return framesSince(page, token, Date.now() - t0);
}

/* ---------- the app, and the workload each scenario needs on screen ---------- */
const HOME = { lat: make.CENTER.lat, lng: make.CENTER.lng, zoom: 14 };
// How much of a drawing of n objects must be on screen for a run to be measuring what it says. The generator lays
// them out over the view this window gives at zoom 14 (tests/perf/make.js, SPREAD), so nearly all of them are: the
// few that are not are at the edges, and how many that is depends on how wide the map is - the side panel's width
// is part of that. A narrower window would show fewer, and this limit is what would say so.
const MOST_OF = n => Math.round(n * 0.95);
const objects = page => page.evaluate(() => MB.test.objects());
const inView = page => page.evaluate(() => MB.test.inView());
const aircraftShown = page => page.evaluate(() => MB.test.aircraft());

// The view back where the drawing is, settled, before a run that is about to move it. A drag leaves the map gliding
// on for a moment after the pointer is up, and a view set while that glide is still running is carried on past where
// it was put, so the map is given until it is still and then put back - and asked again until it is there.
async function home(page) {
  let now = null;
  for (let tries = 0; tries < 3; tries++) {
    await still(page);
    await page.evaluate(v => MB.test.setView(v.lat, v.lng, v.zoom), HOME);
    await still(page);
    now = await view(page);
    if (Math.abs(now.lat - HOME.lat) + Math.abs(now.lng - HOME.lng) < 0.0001 && now.zoom === HOME.zoom) return;
  }
  expect(Math.abs(now.lat - HOME.lat) + Math.abs(now.lng - HOME.lng), `the view is back where the drawing is (${now.lat}, ${now.lng} at ${now.zoom})`).toBeLessThan(0.0001);
  expect(now.zoom, 'at the zoom the drawing was made for').toBe(HOME.zoom);
}

async function app(page, headless) {
  await start(page, { tiles: true });
  results.engine = results.engine || await page.evaluate(() => MB.test.engine);
  results.version = results.version || await page.evaluate(() => MB.APP.version);
  if (!results.browser) {
    const browser = page.context().browser();
    results.browser = {
      name: browser.browserType().name(), version: browser.version(),
      channel: process.env.GENGIS_E2E_CHANNEL || '(playwright\'s own build)',
      headless: !!headless // the fixture, which is what the run was really given
    };
    // What really draws the pixels, which is the first thing to look at when two machines disagree.
    results.webgl = await page.evaluate(() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl');
        const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
        return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : (gl ? 'no renderer info' : 'no webgl');
      } catch (e) { return 'no webgl'; }
    });
  }
}

const P2000 = make.drawing(2000);
const P10000 = make.drawing(10000);

// The code these numbers belong to, read here in Node and not from the page: a baseline nobody can tie to a commit
// is a number without a subject. A run on a tree with uncommitted work in it says so - "abc1234+changes" is honest
// where "abc1234" would be a lie, because that commit cannot produce these numbers. Outside a checkout git says so
// on its error output, which is no part of this: it is swallowed and the answer says there is no checkout.
function commitNow() {
  const git = args => execFileSync('git', args, { cwd: path.join(DIR, '..', '..'), stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  try {
    const head = git(['rev-parse', '--short', 'HEAD']).trim();
    return head + (git(['status', '--porcelain']).trim() ? '+changes' : '');
  } catch (e) { return '(not a git checkout)'; }
}

// What a difference has to be before it is worth reading. Two things are in the way of a smaller one:
// - a scenario's own three runs are a few per cent apart (that is what "within the runs' own spread" below means);
// - and this machine itself drifts between whole runs by far more than that. Measured here, on identical code:
//   428, 350, 350 and 351 ms for the same 2,000-object load; 285 and 392 ms for the same undo; mean frame times of
//   31.7, 27.1, 25.3 and 25.9 ms for the same pan. That is up to 1.4x, the slowest usually the first run after the
//   machine has been left alone. Nothing in a spec can make a computer's clocks behave, so the floor under a finding
//   is set above that drift - which also means a real difference smaller than this cannot be seen from here, and
//   needs a quieter machine or many more runs.
const WORTH_READING = 1.5;
// A share of frames is not read as a ratio: at the display's floor it is 0%, and one frame in two hundred then reads
// as "x infinity". It is read in percentage points, and a scenario has to move by this many to count.
const POINTS_WORTH_READING = 15;

// What one figure of one scenario did, read as honestly as three runs allow: both sides' runs, and a ratio called a
// finding only where the two sets of runs do not overlap at all *and* the difference is beyond the drift above.
// Anything else is this machine measuring itself twice, and saying "x1.2" of that would be making a finding out of
// nothing.
// The 95th percentile is printed and never compared: it is one frame of a few hundred, and on a display that hands
// out whole intervals it steps from 18 to 36 to 54 ms, so it reads as x2 for a single frame's difference.
function figure(label, was, now, unit, inPoints) {
  const lo = xs => Math.min(...xs), hi = xs => Math.max(...xs);
  const apart = hi(was) < lo(now) || hi(now) < lo(was);
  const from = median(was), to = median(now);
  const moved = inPoints ? Math.abs(to - from) : Math.max(to / from, from / to);
  const big = moved >= (inPoints ? POINTS_WORTH_READING : WORTH_READING);
  const by = inPoints ? `${to >= from ? '+' : ''}${round(to - from)} points` : `x${round(to / from)}`;
  const runs = xs => xs.map(v => round(v)).join(', ');
  const said = !apart ? ' - within the runs\' own spread'
    : big ? ` - ${by}, beyond this machine's own drift between runs`
      : ` - ${by}, too small to tell from this machine's drift between runs (up to 1.4x measured)`;
  return { finding: apart && big, apart, text: `${label} ${round(from)} -> ${round(to)}${unit} (was ${runs(was)}; now ${runs(now)})` + said };
}
function compare(key, a, b) {
  const out = [];
  const head = `${key}:` + (b.atTheDisplaysFloor ? ' (at the display\'s floor: only a slowdown can show here)' : '');
  if (b.measured === 'frames' && a.frames && a.frameRuns) {
    const runsOf = (side, what) => side.frameRuns.map(r => r[what]);
    out.push({ text: head });
    out.push(figure('    mean frame', runsOf(a, 'meanMs'), runsOf(b, 'meanMs'), ' ms'));
    out.push(figure('    over one interval', runsOf(a, 'overIntervalPct'), runsOf(b, 'overIntervalPct'), '%', true));
    out.push({ text: `    the display's interval ${a.frames.intervalMs} -> ${b.frames.intervalMs} ms; 95th percentile ` +
      `${a.frames.p95Ms} -> ${b.frames.p95Ms} ms (not compared: it moves a whole interval at a time)` });
  } else if (b.measured === 'frames' || a.measured === 'frames') {
    out.push({ text: `${key}: measured differently in the two runs, so not compared` });
  } else {
    out.push({ text: head });
    out.push(figure('    time', a.runs, b.runs, ' ms'));
  }
  return out;
}

test.beforeAll(() => {
  results.commit = commitNow();
  console.log(`\nGenGIS performance, label "${LABEL}", commit ${results.commit} (${WARMUPS} warm-up run, then ${RUNS} runs, the median kept)\n`);
});

test.afterAll(() => {
  const missing = WANTED.filter(k => !results.scenarios[k]);
  const checked = !!(results.frameCheck && results.frameCheck.passed);
  if (!checked || missing.length) {
    console.log('\nNothing written: ' + (!checked ? 'the frames this machine draws were not checked, or the check failed.'
      : 'these scenarios did not run: ' + missing.join(', ')) +
      '\nA number is only worth reading beside the whole run it came from.\n');
    return;
  }
  results.complete = true; // every scenario ran, in order, in one browser: what makes these numbers comparable
  const name = `${results.engine}-${LABEL}`;
  fs.mkdirSync(path.join(DIR, 'results'), { recursive: true });
  const stamp = results.ran.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(DIR, 'results', `${name}-${stamp}.json`), JSON.stringify(results, null, 2) + '\n');

  if (process.env.GENGIS_PERF_BASELINE) {
    fs.mkdirSync(path.join(DIR, 'baseline'), { recursive: true });
    const to = path.join(DIR, 'baseline', name + '.json');
    if (fs.existsSync(to) && !process.env.GENGIS_PERF_REPLACE) {
      console.log(`\nThe baseline tests/perf/baseline/${name}.json is already there and was left alone.` +
        '\nGENGIS_PERF_REPLACE=1 as well writes over it - read what changed first.');
    } else {
      fs.writeFileSync(to, JSON.stringify(results, null, 2) + '\n');
      console.log(`\nWritten as the baseline: tests/perf/baseline/${name}.json`);
    }
  }

  // The run it is to be read against: the file named (by name in baseline/, or by a path written either way round,
  // because a path typed on Windows has backslashes and one written in a script has slashes), or this engine's own
  // baseline for this label.
  const named = process.env.GENGIS_PERF_AGAINST;
  const against = named
    ? path.resolve(/[\\/]/.test(named) ? named : path.join(DIR, 'baseline', named))
    : path.join(DIR, 'baseline', name + '.json');
  if (fs.existsSync(against) && !process.env.GENGIS_PERF_BASELINE) {
    const before = JSON.parse(fs.readFileSync(against, 'utf8'));
    console.log(`\nAgainst ${path.relative(path.join(DIR, '..', '..'), against)} (${before.engine} ${before.version}, commit ${before.commit}, ${before.ran}):`);
    let findings = 0, apart = 0;
    for (const key of WANTED) {
      const a = before.scenarios[key], b = results.scenarios[key];
      if (!a) { console.log(`  ${key}: not in that run`); continue; }
      for (const line of compare(key, a, b)) { console.log('  ' + line.text); if (line.finding) findings++; else if (line.apart) apart++; }
    }
    // Said in two parts: what moved beyond this machine's own drift, which is worth reading, and what moved clear of
    // both runs' spreads but by less than that - which is not a finding, and must not be reported as nothing either.
    const alsoApart = apart
      ? ` ${apart} figure${apart === 1 ? '' : 's'} moved clear of both runs' spreads, by too little to tell from this machine's drift.`
      : '';
    console.log(findings
      ? `\n${findings} figure${findings === 1 ? '' : 's'} moved beyond what the runs themselves vary by: read ${findings === 1 ? 'it' : 'them'} first.` + alsoApart
      : '\nNothing moved beyond what the runs themselves vary by.' + alsoApart);
  } else if (!process.env.GENGIS_PERF_BASELINE) {
    console.log(`\nNothing to compare with: ${path.relative(path.join(DIR, '..', '..'), against)} is not there.`);
  }
  const floor = WANTED.filter(k => results.scenarios[k].atTheDisplaysFloor);
  const noisy = WANTED.filter(k => results.scenarios[k].noisy);
  if (floor.length) console.log(`\nAt the display's floor, so only a slowdown can show there: ${floor.join(', ')}.`);
  if (noisy.length) console.log(`Noisy - their own runs vary by more than half of a difference worth acting on: ${noisy.join(', ')}.`);
  console.log(`\nResults: tests/perf/results/${name}-${stamp}.json` +
    '\nEvery scenario ran, in order, in one browser: read these numbers only beside another whole run.\n');
});

test('the frames this machine is being measured on', async ({ page, headless }) => {
  await app(page, headless);
  const visibility = await page.evaluate(() => document.visibilityState);
  // An idle second and a half: nothing is happening on the page, so these are the frames the display itself gives.
  const idle = await page.evaluate(() => new Promise(done => {
    const times = [];
    let last = performance.now();
    const tick = now => { times.push(now - last); last = now; if (times.length < 90) requestAnimationFrame(tick); else done(times.slice(1)); };
    requestAnimationFrame(tick);
  }));
  const idleMs = median(idle);
  // 20 ms a frame is 50 a second: under a 60 Hz display's 16.7 ms by enough that a machine with other work on it
  // still passes, and far above the few frames a second a hidden or throttled page is given - which is the failure
  // this is here to catch, and which every number below would silently be made of.
  const passed = visibility === 'visible' && idleMs < 20;
  results.frameCheck = { visibility, idleMedianMs: round(idleMs), idleFps: Math.round(1000 / idleMs), counted: idle.length, limitMs: 20, passed };
  console.log(`  frames: ${results.frameCheck.idleFps} fps idle, page ${visibility}`);

  // And the recorder is sound: two equal recordings in a row count about the same frames. (A recorder whose stopped
  // loop goes on running counts the next recording's frames as well, and every frame figure below would be short.)
  const one = await whileWatching(page, () => page.evaluate(() => new Promise(r => setTimeout(r, 1000))));
  const two = await whileWatching(page, () => page.evaluate(() => new Promise(r => setTimeout(r, 1000))));
  expect(Math.abs(one.counted - two.counted), `two seconds of nothing count the same frames (${one.counted}, ${two.counted})`)
    .toBeLessThan(Math.max(6, one.counted * 0.2));

  expect(visibility, 'the page is visible: a hidden one has its animation frames throttled, and every number in this'
    + ' run would be that throttle. Run it on a screen that is awake, with this window not minimized.').toBe('visible');
  expect(idleMs, `an idle page reaches the display's frame rate: ${round(idleMs)} ms a frame, where 20 ms is the`
    + ' limit. Something else is using this machine, or the browser is throttling this page.').toBeLessThan(20);
});

test('loading a project', async ({ page, headless }) => {
  await app(page, headless);
  const load = (what, project, n) => runs(async () => {
    await page.evaluate(() => MB.newProject());
    await page.waitForFunction(() => MB.serializeProject().features.length === 0);
    const ms = await loadMs(page, project);
    expect(await objects(page), `${what}: every object is on the map`).toBe(n);
    expect(await inView(page), `${what}: and in the view, which is what was drawn`).toBeGreaterThan(MOST_OF(n));
    return ms;
  });
  keep('load-2000', await load('2,000', P2000, 2000), '2,000 objects, until two frames have passed');
  keep('load-10000', await load('10,000', P10000, 10000), '10,000 objects, until two frames have passed');
});

test('undo and redo rebuild the drawing', async ({ page, headless }) => {
  await app(page, headless);
  await loadMs(page, P2000);
  // One object added, so there is a step to take back: undo and redo each rebuild the whole project from its JSON.
  await page.evaluate(() => { MB.restoreFeature({ type: 'marker', latlng: [40.01, -100.01], style: MB.deepClone(MB.currentStyle) }); MB.commit('perf'); });
  expect(await page.evaluate(() => MB.canUndo()), 'there is a step to take back').toBe(true);
  expect(await objects(page), 'the project is the 2,000 and the marker').toBe(2001);

  keep('undo-2000', await runs(async () => {
    const ms = await undoMs(page);
    expect(await objects(page), 'the undo rebuilt the 2,000 without the marker').toBe(2000);
    expect(await inView(page), 'all of them in the view').toBeGreaterThan(MOST_OF(2000));
    await redoMs(page); // put it back for the next run
    return ms;
  }), 'one undo of a 2,000-object project');

  keep('redo-2000', await runs(async () => {
    await undoMs(page);
    const ms = await redoMs(page);
    expect(await objects(page), 'the redo rebuilt all 2,001').toBe(2001);
    return ms;
  }), 'one redo of a 2,000-object project');
});

test('panning and zooming a 2,000-object project', async ({ page, headless }) => {
  await app(page, headless);
  await loadMs(page, P2000);

  keep('pan-2000', await runs(async () => {
    await home(page);
    const drawn = await inView(page);
    expect(drawn, 'the objects are on screen before the pan').toBeGreaterThan(MOST_OF(2000));
    const from = await view(page);
    const out = await whileWatching(page, () => drag(page, { x: 800, y: 400 }, { x: 200, y: 400 }, { steps: 60 }));
    const to = await view(page);
    expect(Math.abs(to.lng - from.lng), 'and the map really moved').toBeGreaterThan(0.01);
    return Object.assign(out, { workload: drawn });
  }), 'a 600 px drag in 60 steps, 2,000 objects in the view');

  keep('zoom-2000', await runs(async () => {
    await home(page);
    const drawn = await inView(page);
    expect(drawn, 'the objects are on screen before the zoom').toBeGreaterThan(MOST_OF(2000));
    const from = await view(page);
    const out = await whileWatching(page, async () => {
      const q = await at(page, { x: 475, y: 375 });
      await page.mouse.move(q.x, q.y);
      for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -120);
      await still(page);
    });
    const to = await view(page);
    expect(to.zoom - from.zoom, 'and the map really zoomed in').toBeGreaterThan(0.5);
    return Object.assign(out, { workload: drawn });
  }), 'eight wheel notches in, 2,000 objects in the view');
});

test('500 aircraft', async ({ page, headless }) => {
  await app(page, headless);
  const list = make.aircraft(500);
  await page.route(feed(page, RECEIVER), route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ now: Date.now() / 1000, aircraft: list })
  }));
  await page.locator('.tabs button[data-tab="data"]').click();
  const item = page.locator('[data-adsb="dump1090"]');
  await item.locator('.adsb-url').fill(feed(page, RECEIVER));
  await item.locator('.adsb-url').press('Enter');
  await expect(item.locator('input[data-act="adsb-toggle"]'), 'the receiver is on').toBeChecked();

  // The aircraft are drawn for the view, so every run puts the view back over them and waits for them to be there.
  const flying = async () => {
    await home(page);
    await expect.poll(() => aircraftShown(page), { message: 'the aircraft are drawn', timeout: 30000 }).toBeGreaterThan(400);
    return aircraftShown(page);
  };

  keep('aircraft-idle', await runs(async () => {
    const drawn = await flying();
    const out = await whileWatching(page, () => page.evaluate(() => new Promise(r => setTimeout(r, 5000))));
    expect(await aircraftShown(page), 'still drawn at the end of it').toBeGreaterThan(400);
    return Object.assign(out, { workload: drawn });
  }), '500 aircraft on the map, five seconds of nothing else');

  keep('aircraft-pan', await runs(async () => {
    const drawn = await flying();
    const from = await view(page);
    const out = await whileWatching(page, () => drag(page, { x: 800, y: 400 }, { x: 200, y: 400 }, { steps: 60 }));
    const to = await view(page);
    expect(Math.abs(to.lng - from.lng), 'and the map really moved').toBeGreaterThan(0.01);
    return Object.assign(out, { workload: drawn });
  }), '500 aircraft, a 600 px drag in 60 steps');

  // The redraw itself, with nothing else in it: no animation frame is waited for, so what is timed is the app's own
  // work and not the browser's next frame.
  keep('aircraft-render', await runs(async () => {
    const drawn = await flying();
    const ms = await page.evaluate(() => {
      const t0 = performance.now();
      for (let i = 0; i < 10; i++) MB.adsb.render();
      return (performance.now() - t0) / 10;
    });
    expect(drawn, 'with the aircraft on screen').toBeGreaterThan(400);
    return ms;
  }), 'one of ten redraws of the whole feed, 500 aircraft in the view');
});

test('dragging a vertex of a 500-vertex outline', async ({ page, headless }) => {
  await app(page, headless);
  const id = await page.evaluate(f => MB.restoreFeature(f).mb.id, make.bigPolygon(500));
  await page.evaluate(() => MB.commit('perf'));
  await tool(page, 'select');
  // The handles are only there while the object is selected, and an undo drops the selection, so every run picks it
  // up again: a run that did not would be dragging the map instead of a vertex.
  const pick = async () => {
    if (!await page.evaluate(i => !!(MB.selected && MB.selected.mb.id === i), id)) {
      await click(page, await page.evaluate(i => MB.test.hitPoint(i), id));
      await page.waitForFunction(i => MB.selected && MB.selected.mb.id === i, id);
    }
  };

  keep('vertex-500', await runs(async () => {
    await home(page);
    await pick();
    const steps = await page.evaluate(() => MB.history.undo.length);
    const from = await view(page);
    const v = (await page.evaluate(i => MB.test.vertices(i), id))[1];
    const out = await whileWatching(page, () => drag(page, v, { x: v.x + 80, y: v.y + 40 }, { steps: 40 }));
    // It was the outline that was edited and not the map that was panned: one step more in the history, the view
    // where it was, and the outline still the one it was. (At 500 points the handles lie a pixel or two apart, so
    // the one under the pointer is a point of the outline or the midpoint between two of them, which becomes a
    // point of its own; either is the same drag and the same redraw.)
    const to = await view(page);
    expect(Math.abs(to.lat - from.lat) + Math.abs(to.lng - from.lng), 'the map did not move under the drag').toBeLessThan(0.0001);
    await page.waitForFunction(n => MB.history.undo.length === n + 1, steps, { timeout: 15000 });
    expect(await page.evaluate(i => MB.test.vertices(i).length, id), 'and the outline is still the one it was').toBeGreaterThan(499);
    await page.evaluate(() => MB.undo()); // the outline back as it was, for the next run
    return Object.assign(out, { workload: 500 });
  }), 'one handle of a 500-point outline dragged 80 px in 40 steps');
});
