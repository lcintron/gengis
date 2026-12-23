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
// switched offline, and nothing outside this machine ever asked for. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start } = require('./support/app');
const { tileServer } = require('./support/tileserver');
const { blockOutside, controlled, cached, statusOf, useServer, download, areaUrls, shellCache } = require('./support/sw');

guard(test);
const blocked = blockOutside(test);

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
  const server = await tiles();
  try {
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
  } finally { await server.close(); }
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
    // what it holds in memory goes with it, and a user's offline map must not.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();

    await expect.poll(() => statusOf(page, urls[urls.length - 1]), { message: 'a worker started afresh serves the area', timeout: 20000 }).toBe(200);
    const served = await Promise.all(urls.map(u => statusOf(page, u)));
    expect(served.filter(s => s === 200).length, `every tile of the area is served (${served.join(',')})`).toBe(urls.length);
  } finally { await server.close(); }
});
