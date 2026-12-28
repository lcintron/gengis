// The service worker in a real browser: the app installed, serving itself and its tiles when there is no network.
// What is checked here is what a user has offline - the tiles they looked at, the areas they downloaded on purpose,
// and the app itself - so every case takes the network away for real: the tiles come from a server of the suite's own
// (support/tileserver.js) which is then closed, or the browser is switched offline.
//
// These are among the only specs that let a service worker run (the "sw" and "sw-installed" projects in
// playwright.config.js; every other project blocks it, so that the page under test is always the files as they are
// now and never a cached copy). They are tagged @sw, which is how the build machine runs them on main only - a worker
// that installs, claims the page and caches it is the flakiest thing in the suite, so nothing here ever waits on a
// clock: it waits for the worker to take the page over, for an entry to appear in a cache, or for a request to be
// answered.
// The app is served here as localhost, which the worker reads as a development host; its installed branch - the one a
// user runs - is sw-installed.spec.js. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still } = require('./support/app');
const { tileServer } = require('./support/tileserver');
const { blockOutsideEveryCase, controlled, cached, cacheExists, statusOf, useServer, tileNow, download, areaUrls, shellCache } = require('./support/sw');

guard(test);
// Every case of this spec, without having to remember it: nothing outside this machine is ever asked for.
const blocked = blockOutsideEveryCase(test);

const OFFLINE_CACHE = 'map-builder-offline'; // sw.js: the areas downloaded on purpose, looked in first and never trimmed
const TILE_CACHE = 'map-builder-tiles';      // sw.js: the tiles the map has drawn, kept as they are drawn

test('the tiles the map has drawn are served from its cache with the server gone', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);

    // First: the worker's own fetches are blocked like the page's. A real tile server, asked for through the worker
    // (which handles every tile address), is not reached - and the block is what refused it.
    const real = 'https://tile.openstreetmap.org/2/1/1.png';
    expect(await statusOf(page, real), 'a real tile server is not reached').not.toBe(200);
    expect(blocked().filter(r => r.url === real && r.byWorker).length,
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

// How much of the middle of the map has a tile on it: the tiles are green, the map's own background is not.
async function coveredOf(page) {
  const box = await page.locator('#map').boundingBox();
  const png = (await page.screenshot({ clip: { x: box.x + 250, y: box.y + 200, width: 400, height: 300 } })).toString('base64');
  return page.evaluate(async src => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + src)).blob());
    const ctx = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d');
    ctx.drawImage(img, 0, 0);
    let on = 0, all = 0;
    for (let x = 10; x < img.width; x += 20) for (let y = 10; y < img.height; y += 20) { const p = ctx.getImageData(x, y, 1, 1).data; all++; if (p[1] - p[0] > 40) on++; }
    return on / all;
  }, png);
}

// The map with no network, over an area whose levels end above the one looked at. The engine tried the level asked for
// and stayed empty until the map was moved; now it goes back to the deepest level the device has, by itself.
test('zoomed in past the levels of an offline area, the map shows the deepest one there is', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await start(page);
    await controlled(page);
    await page.evaluate(() => MB.test.setView(10, 10, 6)); // (away from the areas: nothing of them is drawn, and kept, before)
    await useServer(page, server.origin);
    const failed = await page.evaluate(async () => {
      const bounds = [[39.9, -100.2], [40.1, -99.8]], a = await MB.offline.download({ name: 'Two levels', bounds, zMin: 11, zMax: 12 });
      return a.failed;
    });
    expect(failed, 'the area is stored').toBe(0);
    await server.close();
    await page.context().setOffline(true);
    const asked = [];
    page.on('request', r => { const m = /\/t\/(\d+\/\d+\/\d+)\.png/.exec(r.url()); if (m) asked.push(m[1]); });
    // (as elsewhere: the worker looks for the area every few seconds)
    const [stored] = await areaUrls(page);
    await expect.poll(() => statusOf(page, stored), { timeout: 20000 }).toBe(200);

    const covered = () => coveredOf(page);
    const goTo = async (zoom, how) => {
      await page.evaluate(() => MB.test.setView(10, 10, 6)); // from elsewhere: no tile of the area is on screen before
      await still(page);
      await page.evaluate(([z, pitch]) => { MB.test.setView(40, -100, z); MB.test.setCamera(0, pitch); }, [zoom, how === 'standing' ? 45 : 0]);
      await still(page);
      await expect.poll(covered, { message: `${how} at level ${zoom}: covered without being moved`, timeout: 10000 }).toBeGreaterThan(0.98);
      await page.waitForFunction(() => MB.test.baseMapIn());
    };
    await goTo(13, 'flat');
    await goTo(15, 'flat');
    await goTo(17, 'flat');
    await expect(page.locator('.mb-busy'), 'and nothing is said to be loading').toBeHidden();
    // at rest nothing is tried again
    const at = asked.length;
    await page.waitForTimeout(2000);
    expect(asked.slice(at)).toEqual([]);
    await page.evaluate(() => { MB.terrain.setRelief(true); MB.terrain.setThreeD(true); });
    await goTo(15, 'with relief');
    await goTo(15, 'standing');
    // and no tile was asked for twice on the way to one place: the last of them
    await page.evaluate(() => MB.test.setView(10, 10, 6));
    await still(page);
    await page.waitForFunction(() => MB.test.baseMapIn());
    const from = asked.length;
    await page.evaluate(() => { MB.test.setCamera(0, 0); MB.test.setView(40, -100, 16); });
    await expect.poll(covered).toBeGreaterThan(0.98);
    await page.waitForFunction(() => MB.test.baseMapIn());
    const last = asked.slice(from).filter(t => !/^6\//.test(t));
    expect(last.length).toBeGreaterThan(3);
    expect(last.length, `each tile once (${last.join(' ')})`).toBe(new Set(last).size);
  } finally { await page.context().setOffline(false); await server.close(); }
});

/* The connection back again. Tiles that failed meanwhile stayed as they were, coarse, until the map was zoomed. */
const FAR = () => MB.test.setView(10, 10, 6);
// The app over a stored area that ends at level 12, looked at from level 14 with no network. `heard`: whether the page
// is told that it is online again (the Android app never is). `nothing`: nothing is stored, so all of the view fails.
async function cutOff(page, server, heard, nothing) {
  if (!heard) await page.addInitScript(() => window.addEventListener('online', e => e.stopImmediatePropagation(), true));
  await start(page);
  await controlled(page);
  await page.evaluate(FAR);
  await useServer(page, server.origin);
  if (!nothing) expect(await page.evaluate(() => MB.offline.download({ name: 'Two levels', bounds: [[39.9, -100.2], [40.1, -99.8]], zMin: 11, zMax: 12 }).then(a => a.failed))).toBe(0);
  await page.waitForFunction(() => MB.test.baseMapIn());
  await page.context().setOffline(true);
  if (!nothing) {
    const [stored] = await areaUrls(page);
    await expect.poll(() => statusOf(page, stored), { timeout: 20000 }).toBe(200);
  }
  await page.evaluate(z => MB.test.setView(40, -100, z), nothing ? 15 : 14);
  await settled(page);
  if (nothing) expect(await coveredOf(page), 'nothing at all to show').toBe(0);
  else expect(await coveredOf(page), 'the stored level, drawn larger').toBeGreaterThan(0.98);
  server.calls.length = 0;
}
// At rest, with nothing on its way and nothing new asked for, the call to the server of tiles that failed included.
async function settled(page) {
  await still(page);
  let last = '';
  await expect.poll(async () => {
    const now = await page.evaluate(() => JSON.stringify([MB.test.baseMapAtRest(), MB.test.baseMapTally()])), same = now === last && now.startsWith('[true');
    last = now;
    return same;
  }, { intervals: [400] }).toBe(true);
}
const tilesOf = (server, z) => server.calls.filter(c => c.startsWith('GET /t/' + (z === undefined ? '' : z + '/')));
const eachOnce = list => { expect(list.length, list.join(' ')).toBe(new Set(list).size); return list.length; };

for (const how of ['the map is moved a little', 'the page is shown again', 'the browser says it is online']) {
  test(`tiles that failed with no network are fetched once it is back and ${how}`, { tag: '@sw' }, async ({ page }) => {
    const server = await tileServer(), online = /online/.test(how);
    try {
      await cutOff(page, server, online);
      server.slow = 600;
      await page.context().setOffline(false);
      if (!online) {
        await page.waitForTimeout(1500);
        expect(server.calls, 'a map at rest that is told nothing asks for nothing').toEqual([]);
        if (/moved/.test(how)) await page.evaluate(() => MB.test.setView(40.0004, -100, 14));
        else await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      }
      await expect.poll(() => tilesOf(server, 14).length, { timeout: 10000 }).toBeGreaterThan(0);
      expect(await coveredOf(page), 'the coarser ones stay until these are in').toBeGreaterThan(0.98);
      await settled(page);
      expect(eachOnce(tilesOf(server)), 'every tile of the view, once').toBeGreaterThan(8);
      expect(tilesOf(server).length, 'and none of a coarser level').toBe(tilesOf(server, 14).length);
      expect(server.calls.filter(c => c === 'HEAD /').length, 'the server was looked for once').toBeLessThanOrEqual(2);
      expect(await page.evaluate(() => MB.test.baseMapLacks()), 'and the view is whole').toBe(0);
      expect(await coveredOf(page)).toBeGreaterThan(0.98);
      await expect(page.locator('.mb-busy')).toBeHidden();
      const at = server.calls.length;
      await page.waitForTimeout(2000);
      expect(server.calls.slice(at), 'quiet again').toEqual([]);
    } finally { await page.context().setOffline(false); await server.close(); }
  });
}

// Every level failed, from the one looked at to the coarsest: what is asked for then is the level looked at.
for (const how of ['at rest, the browser says it is online', 'at rest, the page is shown again', 'panned a little']) {
  test(`a view that failed whole is there again once the network is back: ${how}`, { tag: '@sw' }, async ({ page }) => {
    const server = await tileServer(), online = /online/.test(how);
    try {
      await cutOff(page, server, online, true);
      await page.context().setOffline(false);
      if (/shown/.test(how)) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      if (/panned/.test(how)) await page.evaluate(() => MB.test.setView(40.0002, -100, 15));
      await expect.poll(() => coveredOf(page), { timeout: 10000 }).toBeGreaterThan(0.98);
      await settled(page);
      expect(await page.evaluate(() => MB.test.baseMapLacks())).toBe(0);
      expect(eachOnce(tilesOf(server))).toBe(tilesOf(server, 15).length);
      const at = server.calls.length;
      await page.waitForTimeout(1500);
      expect(server.calls.slice(at)).toEqual([]);
    } finally { await page.context().setOffline(false); await server.close(); }
  });
}

// A phone that goes from WiFi to mobile data: whatever is asked for in between fails, and the server is there again by
// the time the map is at rest.
test('a view whose tiles all failed in a break that is over at once is there', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await start(page);
    await controlled(page);
    await page.evaluate(FAR);
    await useServer(page, server.origin);
    await settled(page);
    server.calls.length = 0;
    // refused until the server is called, which is once all of them have failed (to the page the same as no connection)
    server.refuse = () => !server.calls.includes('HEAD /');
    await page.evaluate(() => MB.test.setView(40, -100, 15));
    await expect.poll(() => coveredOf(page), { timeout: 10000 }).toBeGreaterThan(0.98);
    await settled(page);
    expect(await page.evaluate(() => MB.test.baseMapLacks())).toBe(0);
    expect(tilesOf(server, 15).length, 'the level looked at, once more').toBe(2 * new Set(tilesOf(server, 15)).size);
  } finally { await server.close(); }
});

test('a server that refuses every tile is asked one round more, and no other as the map is moved', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await start(page);
    await controlled(page);
    await page.evaluate(FAR);
    server.refuse = () => true;
    await useServer(page, server.origin);
    await settled(page);
    // (of the level looked at: the coarsest of all are the same in every view, and the engine asks for them each time)
    const times = () => { const n = {}; for (const c of tilesOf(server, 6)) n[c] = (n[c] || 0) + 1; return Object.values(n); };
    expect(Math.max(...times()), 'the first view').toBe(2);
    const twice = times().filter(n => n > 1).length;
    for (const lng of [40, 80, 120]) { await page.evaluate(x => MB.test.setView(10, x, 6), lng); await settled(page); }
    expect(times().filter(n => n > 1).length, 'and none of the next ones').toBe(twice);
    const at = server.calls.length;
    await page.waitForTimeout(1500);
    expect(server.calls.slice(at)).toEqual([]);
  } finally { await server.close(); }
});

test('back with relief and 3D on, the tiles that failed are fetched too', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await cutOff(page, server, false);
    await page.evaluate(() => { MB.terrain.setRelief(true); MB.terrain.setThreeD(true); MB.test.setCamera(20, 45); });
    await settled(page);
    await page.context().setOffline(false);
    server.calls.length = 0;
    await page.evaluate(() => MB.test.setView(40.0004, -100, 14));
    await expect.poll(() => page.evaluate(() => MB.test.baseMapLacks()), { timeout: 15000 }).toBe(0);
    await settled(page);
    expect(eachOnce(tilesOf(server))).toBeGreaterThan(8);
  } finally { await page.context().setOffline(false); await server.close(); }
});

test('tiles the server itself refuses are never asked for again, and the coarser ones it has are', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    // a regional map: nothing at level 14 east of the middle, and it is known from the network being there
    server.refuse = (z, x) => z === 14 && x >= 3640;
    await cutOff(page, server, false);
    await page.context().setOffline(false);
    const pan = async lng => { await page.evaluate(x => MB.test.setView(40.0004, x, 14), lng); await settled(page); };
    await pan(-100);
    const refused = tilesOf(server, 14).filter(c => +c.split('/')[3] >= 3640);
    expect(refused.length, 'some of the view it does not have').toBeGreaterThan(0);
    eachOnce(tilesOf(server));
    expect(tilesOf(server, 13).length, 'there the level above is fetched').toBeGreaterThan(0);
    expect(await coveredOf(page)).toBeGreaterThan(0.98);
    // moved about over the same ground, tiles come and nothing is tried again
    const at = server.calls.length;
    for (const lng of [-100.001, -100.002, -100.003]) await pan(lng);
    expect(server.calls.slice(at).filter(c => refused.includes(c)), 'an answer is an answer').toEqual([]);
    const rest = server.calls.length;
    await page.waitForTimeout(2000);
    expect(server.calls.slice(rest)).toEqual([]);
  } finally { await page.context().setOffline(false); await server.close(); }
});

test('the app itself comes up with the network gone, once its worker has installed it', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
    await start(page);
    await controlled(page);
    await useServer(page, server.origin);
    // The worker installed the app as a set of files, the page among them (sw.js keeps each version's shell in a
    // cache named after it, so that a new release replaces its files as a set).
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
  } finally { await server.close(); }
});

// The bug this is the regression for: the worker remembers for a few seconds whether an area cache exists, and the
// hot path then opened it - so a tile drawn in those few seconds after the app deleted that cache (the last area
// deleted, or the clean-up at start-up) made the cache again, empty, and every tile from then on was looked up in an
// empty cache, for ever.
test('a tile drawn right after the last area is deleted does not make the area cache again', { tag: '@sw' }, async ({ page }) => {
  const server = await tileServer();
  try {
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
