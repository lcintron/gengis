// The service worker in a real browser: the app installed, serving itself and its tiles when there is no network.
// What is checked here is what a user has offline - the tiles they looked at, the areas they downloaded on purpose,
// and the app itself - so every case takes the network away for real: the tiles come from a server of the suite's own
// (support/tileserver.js) which is then closed, or the browser is switched offline.
//
// These are the only specs that let a service worker run (the "sw" project in playwright.config.js; every other
// project blocks it, so that the page under test is always the files as they are now and never a cached copy). They
// are tagged @sw, which is how the build machine runs them on main only - a worker that installs, claims the page and
// caches it is the flakiest thing in the suite, so nothing here ever waits on a clock: it waits for the worker to
// take the page over, for an entry to appear in a cache, or for a request to be answered.
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still } = require('./support/app');
const { tileServer, provider } = require('./support/tileserver');

guard(test);

const OFFLINE_CACHE = 'map-builder-offline'; // sw.js: the areas downloaded on purpose, looked in first and never trimmed
const TILE_CACHE = 'map-builder-tiles';      // sw.js: the tiles the map has drawn, kept as they are drawn

// Nothing outside the app's own server is ever asked for. This is the context's own block and not the page's
// (support/app.js): what a service worker fetches is the worker's own request, not the page's, and only a block on
// the context sees those. What it blocked is kept, so a case can show that a worker's own fetch was caught by it -
// the one thing here that, if it were wrong, would quietly send a test suite out to a real tile server.
async function blockOutsideThePage(page) {
  const blocked = [];
  await page.context().route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    blocked.push({ url: route.request().url(), byWorker: !!route.request().serviceWorker() });
    return route.abort();
  });
  return { blocked: () => blocked.slice() };
}

// The page is the installed app: its worker has installed and taken the page over (sw.js claims its clients as soon
// as it activates), which is from when on the worker answers what the page asks for.
const controlled = page => page.waitForFunction(() => !!navigator.serviceWorker.controller);

// What a cache holds, asked without making one where there is none.
const cached = (page, name) => page.evaluate(n => caches.has(n)
  .then(has => (has ? caches.open(n).then(c => c.keys()).then(ks => ks.map(r => r.url)) : [])), name);
const cacheExists = (page, name) => page.evaluate(n => caches.has(n), name);
// What the page gets when it asks for an address: the status, or 0 where the request failed outright.
const statusOf = (page, url) => page.evaluate(u => fetch(u).then(r => r.status, () => 0), url);

// The suite's own tile server as the base map, with the map settled on it.
async function useServer(page, origin) {
  await page.evaluate(p => { MB.settings.providers = [p]; MB.saveSettings(); MB.setBasemap('custom:' + p.id); }, provider(origin));
  await page.waitForFunction(() => MB.state.basemap === 'custom:swtiles');
  await still(page);
}
// The address of the tile under the middle of the view: one the map has certainly asked for.
const tileNow = page => page.evaluate(() => {
  const v = MB.test.view(), t = MB.test.tileCover(v.lat, v.lng);
  return t ? MB.test.tileUrls(t.x, t.y)[0] : null;
});
// An offline area over the view, at a level the map is not showing, so its tiles can only come from the area.
const AREA = { name: 'Downloaded area', bounds: [[39.9, -100.2], [40.1, -99.8]], zMin: 10, zMax: 10 };
const download = page => page.evaluate(a => MB.offline.download(a).then(j => ({ done: j.done, failed: j.failed })), AREA);
const areaUrls = page => page.evaluate(() => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[0]) || [])));

test('the tiles the map has drawn are served from its cache with the server gone', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    const outside = await blockOutsideThePage(page);
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);

    // First: the worker's own fetches are blocked like the page's. A real tile server, asked for through the worker
    // (which handles every tile address), is not reached - and the block is what refused it.
    const real = 'https://tile.openstreetmap.org/2/1/1.png';
    expect(await statusOf(page, real), 'a real tile server is not reached').not.toBe(200);
    expect(outside.blocked().filter(r => r.url === real && r.byWorker).length,
      'and it was the block on the context that refused the worker\'s own request').toBeGreaterThan(0);

    // The map drew this tile, so the worker kept it (only tiles drawn on the map are kept: the app's own preloads
    // and area downloads are not).
    const drawn = await tileNow(page);
    expect(drawn, 'the base map has an address for the middle of the view').toBeTruthy();
    await expect.poll(() => cached(page, TILE_CACHE), { message: 'the tile the map drew is in the rolling cache', timeout: 15000 })
      .toContain(drawn);
    expect(server.hits().length, 'and it came from the server').toBeGreaterThan(0);

    await server.close();
    // Proof that it is really gone: a tile of the same server that nothing has in hand cannot be had at all.
    const never = server.url(2, 1, 1); // a level the map has never shown
    expect(await statusOf(page, never), 'with the server closed there is no tile to be had').not.toBe(200);
    expect(await statusOf(page, drawn), 'but the one the map drew is still served, from the cache').toBe(200);
  } finally { await server.close(); }
});

test('an area downloaded on purpose is served when there is no network', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await blockOutsideThePage(page);
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);

    const job = await download(page);
    expect(job.failed, 'every tile of the area was stored').toBe(0);
    expect(job.done, 'and there are some').toBeGreaterThan(0);
    const urls = await areaUrls(page);
    expect(urls.length, 'the area has addresses of its own').toBeGreaterThan(0);
    expect(await cached(page, OFFLINE_CACHE), 'which is what the area cache holds').toEqual(expect.arrayContaining(urls));
    // The area is at a level the map is not showing, so none of its tiles is in the rolling cache: what answers
    // below can only be the area itself.
    expect(await cached(page, TILE_CACHE), 'and none of them is a tile the map drew').not.toContain(urls[0]);

    await server.close();
    const never = server.url(2, 1, 1);
    expect(await statusOf(page, never), 'the network is gone').not.toBe(200);
    // The worker asks every few seconds whether there is an area cache at all, so the first tile after a download
    // may still be answered from before that: it is asked for until it is served, never after a wait of so long.
    await expect.poll(() => statusOf(page, urls[0]), { message: 'the downloaded tile is served with no network at all', timeout: 20000 }).toBe(200);
  } finally { await server.close(); }
});

test('the app itself comes up with the network gone, once its worker has installed it', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await blockOutsideThePage(page);
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);
    // The worker installed the app as a set of files, the page among them (sw.js keeps each version's shell in a
    // cache named after it, so that a new release replaces its files as a set).
    const shell = 'gengis-' + (await page.evaluate(() => MB.APP.version)) + '-shell';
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
  } finally { await server.close(); }
});

// The bug this is the regression for: the worker remembers for a few seconds whether an area cache exists, and the
// hot path then opened it - so a tile drawn in those few seconds after the app deleted that cache (the last area
// deleted, or the clean-up at start-up) made the cache again, empty, and every tile from then on was looked up in an
// empty cache, for ever.
test('a tile drawn right after the last area is deleted does not make the area cache again', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await blockOutsideThePage(page);
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);

    const job = await download(page);
    expect(job.done, 'the area was downloaded').toBeGreaterThan(0);
    const urls = await areaUrls(page);
    expect(await cacheExists(page, OFFLINE_CACHE), 'so the area cache is there').toBe(true);

    // The worker has to have looked and found that cache, or there is nothing here to go wrong: with the server
    // closed, a tile of the area answering at all is the worker serving it from there, and from that moment on the
    // worker is holding the answer it remembers for a few seconds.
    await server.close();
    await expect.poll(() => statusOf(page, urls[0]), { message: 'the worker is serving the area', timeout: 20000 }).toBe(200);

    expect(await page.evaluate(() => MB.offline.remove(MB.offline.areas[0].id)), 'the last area is deleted').toBe('deleted');
    expect(await cacheExists(page, OFFLINE_CACHE), 'the app takes the cache with it: nothing is left to keep').toBe(false);

    // And now the map draws tiles again, at once - inside the few seconds the worker remembers that cache by. A move
    // to new ground, and one address asked for outright so that there is no doubt the worker has been through its
    // tile path and come out the other end.
    await page.evaluate(() => MB.test.setView(41, -101, 14));
    await still(page);
    const fresh = await tileNow(page);
    expect(await statusOf(page, fresh), 'nothing has that ground, and no server to ask').not.toBe(200);
    expect(await cacheExists(page, OFFLINE_CACHE),
      'and no empty area cache was made for the worker to look in on every tile from now on').toBe(false);
  } finally { await server.close(); }
});
