// The service worker's installed branch: the app as a user runs it, which localhost never exercises.
//
// sw.js treats localhost as a development host (DEV): there the app's own files are fetched from the network first,
// so an edit shows up at once. Everywhere else - which is every real install - the files come from the version's own
// cache first and the network is only asked for what is not part of the shell. That is the branch a user's app runs
// every time it starts, and the one that has to work with no network at all, so it is tested here: the app is served
// under a name that is not localhost (playwright.config.js, the "sw-installed" project, which resolves that name to
// this machine inside the browser and treats the origin as secure so that a worker installs on it).
//
// Everything else is as sw.spec.js: tiles from a server of the suite's own which is then closed, the browser
// switched offline, and nothing outside this machine ever asked for - here also at the browser's own level, through
// a proxy that goes nowhere (support/noproxy.js), because a browser sent to a name that is not localhost may ask a
// service of its own about that address, and no route on a page or a context can see a request the browser itself
// makes. (Run with: npm run e2e)
'use strict';
const net = require('net');
const { test, expect } = require('@playwright/test');
const { guard, start, still, TILE_PNG } = require('./support/app');
const { tileServer } = require('./support/tileserver');
const { blockOutsideEveryCase, watchWorkerRequests, controlled, cached, statusOf, useServer, download, areaUrls, shellCache } = require('./support/sw');

guard(test);
const blocked = blockOutsideEveryCase(test);

// What the proxy that goes nowhere was asked for, read after every case: a request the browser makes on its own
// account has nothing to do with what the page was doing at the time, so it is read per case and not per step.
// Edge does ask services of its own here - its SmartScreen, handed the address of any navigation to a host that is
// not localhost, and a few besides - and that is why the browser is started with this proxy (playwright.config.js):
// it connects to nothing, so every request handed to it is refused instead of going out, and it writes down what it
// was asked for, so a run can say what the browser did. What no proxy setting reaches is the browser's own start-up:
// one connection a run goes out directly on port 443, in this project and in the plain "sw" one alike - a browser
// starting, not anything this suite asked for, and nothing this or any other proxy can see or refuse. What is
// checked after every case is the thing that would matter if one of the requests the proxy does see ever got out:
// that none of them carried the address the app is served under.
const { PORT: PROXY_PORT, asked: askedFor } = require('./support/noproxy');

test.afterEach(async ({}, info) => {
  const asked = await askedFor();
  const carried = asked.filter(a => a.mentions.length);
  expect(carried.map(a => a.host), `${info.title}: nothing was told the address this app is served under`).toEqual([]);
  // What was asked of the proxy, refused every one: said out loud rather than passed over, so that a browser which
  // starts asking for something new is noticed by whoever reads the run.
  const hosts = Array.from(new Set(asked.map(a => a.host)));
  if (hosts.length) console.log(`  (asked of the proxy and refused: ${hosts.join(', ')})`);
});

// And that reading means something only if the proxy is really in the way and really writing things down, so: one
// request made through it by hand, from here, which is neither the browser's nor the page's. It is looked for by its
// own host and not by how long the list is, because the proxy is one server for the whole run (and for a run that
// reuses it, for the whole machine): the list is there from before and goes on growing.
// (a host of this very case's own, so that a repeated run - or one that reuses the server - still finds exactly one)
let asks = 0;
test('the proxy that goes nowhere is in the way, and says what it was asked for', { tag: '@sw' }, async () => {
  const MINE = `nowhere-${process.pid}-${++asks}.example.test:443`;
  expect((await askedFor()).filter(a => a.host === MINE), 'nothing has asked for this host yet').toEqual([]);
  const answer = await new Promise((done, fail) => {
    const socket = net.connect(PROXY_PORT, '127.0.0.1', () => socket.write(`CONNECT ${MINE} HTTP/1.1\r\nHost: ${MINE}\r\n\r\n`));
    let said = '';
    socket.on('data', d => { said += d; });
    socket.on('end', () => done(said));
    socket.on('error', fail);
  });
  expect(answer, 'a tunnel out of this machine is refused').toContain('502');
  expect((await askedFor()).filter(a => a.host === MINE).length, 'and the refusal is written down, once').toBe(1);
});

// The worker itself, which is the only place the branch it is on can be read. Asked of the worker and not guessed
// from the address, because the address is only how the branch is chosen.
async function workerSays(page) {
  const workers = page.context().serviceWorkers();
  expect(workers.length, 'the page has a service worker').toBeGreaterThan(0);
  return workers[0].evaluate(() => ({ dev: DEV, host: self.location.hostname, version: VERSION }));
}

// The tile server under a name of this machine's own, as the app is served here.
const tiles = () => tileServer({ host: 'tiles.test' });

test('the installed app comes up with no network, from the files its worker cached', { tag: '@sw' }, async ({ page }) => {
  const server = await tiles();
  try {
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);

    // This is the installed branch and not the development one: the whole point of this project.
    const worker = await workerSays(page);
    expect(worker.dev, `the worker is on its installed branch (host ${worker.host})`).toBe(false);
    expect(worker.host, 'under a name that is not localhost').not.toBe('localhost');

    const shell = await shellCache(page);
    await expect.poll(() => cached(page, shell),
      { message: 'the app\'s own files are in the cache its worker installed', timeout: 15000 })
      .toContain(new URL('index.html', page.url()).href);

    await page.context().setOffline(true);
    try {
      await page.reload();
      await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
      expect(await page.evaluate(() => navigator.onLine), 'it came up with no network at all').toBe(false);
      await expect(page.locator('#toolbar'), 'and it is the app, not a browser error page').toBeVisible();
      expect(await page.evaluate(() => MB.test.size().x), 'with a map of its own').toBeGreaterThan(100);
    } finally { await page.context().setOffline(false); }

    // And this branch is as shut in as the other one: a real tile server, asked for through the worker, is not
    // reached, and the block on the context is what refused the worker's own request.
    const real = 'https://tile.openstreetmap.org/2/1/1.png';
    expect(await statusOf(page, real), 'a real tile server is not reached').not.toBe(200);
    expect(blocked().filter(r => r.url === real && r.byWorker).length, 'and the block refused it').toBeGreaterThan(0);
  } finally { await server.close(); }
});

test('an address with parameters comes up offline as well, at the place it names', { tag: '@sw' }, async ({ page }) => {
  // (no tile server here: this case never puts one on the map)
  await start(page);
  await controlled(page);
  const shell = await shellCache(page);
  await expect.poll(() => cached(page, shell), { message: 'the app is installed', timeout: 15000 })
    .toContain(new URL('index.html', page.url()).href);

  // A page address may carry parameters (a place to open at, a sign-in coming back): the installed branch answers
  // those from the cached page, which is the one thing it has to do differently from a plain address.
  await page.context().setOffline(true);
  try {
    await page.goto('/?lat=41&lon=-99&zoom=10');
    await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
    await expect(page.locator('#toolbar'), 'the app came up').toBeVisible();
    const where = await page.evaluate(() => MB.test.view());
    expect(Math.round(where.lat), 'at the latitude the address names').toBe(41);
    expect(Math.round(where.lng), 'and its longitude').toBe(-99);
    expect(where.zoom, 'and its zoom').toBe(10);
  } finally { await page.context().setOffline(false); }
});

// What "installed" means, and the one thing this branch is for: the app's own files come from the cache, and the
// network is not asked. Online, with the network right there to be used - offline it could not tell a cache-first
// worker from a network-first one with the cache behind it.
test('the installed app is served from its cache even with the network there', { tag: '@sw' }, async ({ page }) => {
  await start(page);
  await controlled(page);
  const shell = await shellCache(page);
  await expect.poll(() => cached(page, shell), { message: 'the app is installed', timeout: 15000 })
    .toContain(new URL('index.html', page.url()).href);
  const held = await cached(page, shell);
  const ownFiles = held.filter(u => /\/(index\.html|js\/app\.js|css\/app\.css)$/.test(u));
  expect(ownFiles.length, 'the page, its code and its style are among the files it installed').toBe(3);

  // From here on, every request the worker itself makes is written down.
  const worker = watchWorkerRequests(page);
  const at = worker.mark();
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await expect(page.locator('#toolbar'), 'the app came up').toBeVisible();
  expect(await page.evaluate(() => navigator.onLine), 'with the network there to be used').toBe(true);

  // Not one of the app's own files was fetched: they came out of the cache the worker installed. (A worker that
  // went to the network first, cache behind it, would have asked for every one of them.)
  const asked = worker.since(at).filter(u => ownFiles.includes(u));
  expect(asked, 'the app was served from its cache, and nothing of it was asked of the server').toEqual([]);
});

test('a downloaded area is served again after the worker has been stopped', { tag: '@sw' }, async ({ page }) => {
  const server = await tiles();
  try {
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);
    const job = await download(page);
    expect(job.done, 'the area was downloaded').toBeGreaterThan(0);
    const urls = await areaUrls(page);

    await server.close();
    await expect.poll(() => statusOf(page, urls[0]), { message: 'the area is served with the server gone', timeout: 20000 }).toBe(200);

    // A worker is stopped whenever the browser feels like it and started again by the next request it has to answer:
    // what it holds in memory goes with it, and a user's offline map must not. A mark is left in the worker's own
    // global first, so that what answers afterwards can be shown to be a worker that was started afresh and not the
    // one that was there before.
    await page.context().serviceWorkers()[0].evaluate(() => { self.swWasHere = true; });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();

    await expect.poll(() => statusOf(page, urls[urls.length - 1]), { message: 'a worker started afresh serves the area', timeout: 20000 }).toBe(200);
    const afresh = page.context().serviceWorkers();
    expect(afresh.length, 'a worker is running again').toBeGreaterThan(0);
    expect(await afresh[afresh.length - 1].evaluate(() => self.swWasHere === true),
      'and it is a new one: nothing it held in memory survived').toBe(false);
    const served = await Promise.all(urls.map(u => statusOf(page, u)));
    expect(served.filter(s => s === 200).length, `every tile of the area is served (${served.join(',')})`).toBe(urls.length);
  } finally { await server.close(); }
});

// The very first visit: the map is drawn before there is a worker, so nothing it drew passed through one. (The worker
// is held back here until the map is there, or a quick one would have been in time.) The base map is the app's own
// default, answered here for its real address.
test('a first visit is enough: the map it showed is there again with no network', { tag: '@sw' }, async ({ page }) => {
  const ESRI = /^https:\/\/server\.arcgisonline\.com\//, byPage = [], byWorker = [];
  let network = true;
  page.on('request', r => { if (ESRI.test(r.url())) byPage.push(r.url()); });
  // (what the page asks for itself, before there is a worker, is answered by start)
  await page.context().route(ESRI, route => {
    if (!network) return route.abort();
    byWorker.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' }, body: TILE_PNG });
  });
  await page.addInitScript(() => {
    const install = ServiceWorkerContainer.prototype.register;
    ServiceWorkerContainer.prototype.register = function (...a) { return new Promise(done => { window.installWorker = () => done(install.apply(this, a)); }); };
  });
  await start(page, { tiles: true });
  await still(page);
  // The tiles of this view: start moved the map here from the one the app opens at, a level up. That one's may all be
  // in before the first of these is asked for, so the map is drawn once these have been asked for and are in.
  const level = await page.evaluate(() => { const v = MB.test.view(); return MB.test.tileCover(v.lat, v.lng).z; });
  const ofView = () => Array.from(new Set(byPage)).filter(u => u.includes(`/tile/${level}/`)).sort();
  await expect.poll(() => ofView().length, { message: 'the tiles of the view are asked for' }).toBeGreaterThan(3);
  await page.waitForFunction(() => MB.test.baseMapIn());
  const shown = ofView();
  expect(byWorker, 'with no worker').toEqual([]);

  await page.evaluate(() => window.installWorker());
  await controlled(page);
  await expect.poll(async () => (await cached(page, 'map-builder-tiles')).sort(), { message: 'the worker holds what the map shows', timeout: 15000 }).toEqual(shown);
  expect(byWorker.slice().sort(), 'each asked for once more, and nothing else').toEqual(shown);

  network = false;
  await page.context().setOffline(true);
  try {
    await page.reload();
    await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
    await expect.poll(() => page.evaluate(() => MB.test.baseMapTally().got), { message: 'the map is there with no network' }).toBeGreaterThanOrEqual(shown.length);
    expect(await page.evaluate(() => MB.test.baseMapTally().failed), 'whole').toBe(0);
  } finally { await page.context().setOffline(false); }
});
