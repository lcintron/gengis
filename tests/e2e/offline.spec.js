// Offline areas in a real browser, against the browser's own Cache Storage: downloading the view (the count and the
// size the dialog promises, the cap on a volunteer-run server, the progress it shows, and a download canceled
// part-way leaving neither an area nor a tile behind), deleting one (the cache goes with the last area; a second area
// over the same ground keeps the tiles they share), the preload of the next zoom level, and - the oldest story here -
// an area that was downloaded before the tile addresses were fixed: it stored its tiles where the map never looks for
// them, so the app says so beside that area and takes those tiles out of the cache, once per device, and the
// Re-download button beside it puts the area right.
// The addresses themselves are pinned in tiles.spec.js; what is checked here is what a user sees and what is left in
// the cache. Serving those tiles back to the map is the service worker's work (sw.spec.js). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { guard, start, still, view, TILE_PNG } = require('./support/app');

guard(test);

const PROVIDERS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'tiles', 'providers.json'), 'utf8')).providers;
const CACHE = 'map-builder-offline';
// The area a user downloaded before the fix: 512 px tiles, so its addresses are the level below its zoom range.
const AREA = {
  id: 'old-area', name: 'Harbor', bounds: [[40.5, -74.3], [40.9, -73.7]], zMin: 11, zMax: 11,
  basemap: 'custom:big512', basemapName: 'XYZ 512 px tiles', tiles: 12, failed: 0, bytes: 1200000, dataCells: 0, created: 1700000000000
};
// Tiles as that download stored them: the columns and rows of zoom 11's own grid (601-604 by 768-771 over this
// ground), labeled with level 10 - where the map asks for columns 300-302 by rows 384-385. Written out here by
// hand, not worked out by anything under test.
const STRAYS = ['https://tiles.example.com/hd/10/601/768.png', 'https://tiles.example.com/hd/10/604/771.png'];
// A tile of a base map the fix never changed, on the same host: it must still be there afterwards.
const KEEP = 'https://tiles.example.com/zone/10/301/770.png';

const cacheKeys = page => page.evaluate(name => caches.open(name).then(c => c.keys()).then(ks => ks.map(r => r.url).sort()), CACHE);
// Whether the cache is there at all - asked without opening it, which would make one where there is none (the
// service worker looks in it on every tile the map draws for as long as it exists).
const cacheExists = page => page.evaluate(name => caches.has(name), CACHE);
// What an area holds now, by its own addressing, as the app would ask for it.
const areaUrls = (page, i) => page.evaluate(n => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[n]) || [])).sort(), i || 0);
const areas = page => page.evaluate(() => MB.offline.areas.map(a => ({ name: a.name, tiles: a.tiles, zMin: a.zMin, zMax: a.zMax })));

// The fixture providers in place and one of them on screen, with the map where start() left it.
async function useProvider(page, key) {
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);
  await page.evaluate(k => MB.setBasemap(k), key);
  await page.waitForFunction(k => MB.state.basemap === k, key);
  await still(page);
}

// The download dialog itself, and the question a delete asks (the app keeps other dialogs in the page, hidden).
const dialog = page => page.locator('.modal:has(#oaTitle)');
const question = page => page.locator('.modal.mb-ask');

// The download dialog, from the Offline areas section of the Settings panel.
async function openDialog(page) {
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#offlineSection [data-act="new"]').click();
  await expect(page.locator('#oaStart')).toBeVisible();
}
// Its zoom range. Each end clamps against the other - a lowest above the highest drags the highest up - so the
// lowest is set first and then once more, whichever way the range is moving.
async function levels(page, zMin, zMax) {
  for (const [which, z] of [['#oaMin', zMin], ['#oaMax', zMax], ['#oaMin', zMin]]) {
    await page.locator(which).fill(String(z));
    await page.locator(which).dispatchEvent('input');
  }
  await expect(page.locator('#oaMinVal')).toHaveText(String(zMin));
  await expect(page.locator('#oaMaxVal')).toHaveText(String(zMax));
}
// What the dialog promises: { Tiles: '36', 'Estimated size': '~0.8 MB', Area: '...' }.
const promised = page => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#oaEstimate div')).map(row => Array.from(row.querySelectorAll('span')).map(s => s.textContent));
  return Object.fromEntries(rows);
});
const tileCount = p => Number(String(p.Tiles).replace(/[^\d]/g, ''));

// Tile requests answered from here, counted, and - once hold(n) has been called - held after the next n of them, as
// a slow server holds them: a download can then be caught half way through. Registered after start(), which blocks
// everything outside the server under test; Playwright tries handlers in reverse order of registration, so this one
// answers first.
async function holdTiles(page, glob) {
  let allow = Infinity;
  const held = [];
  await page.route(glob, async route => {
    if (allow <= 0) await new Promise(r => held.push(r)); else allow--;
    try {
      await route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: TILE_PNG });
    } catch (e) { /* the page gave up on it (a canceled download aborts its fetches) */ }
  });
  return { hold: n => { allow = n; }, release: () => held.splice(0).forEach(r => r()) };
}

test('an area stored under the old addresses asks to be downloaded again, and a re-download puts it right', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);

  // This device as it was before the fix: an area with no stamp on it, its tiles under the old addresses, and the
  // clean-up not yet run here.
  await page.evaluate(async ([area, strays, keep, cache]) => {
    localStorage.setItem('gengis.offline', JSON.stringify([area]));
    localStorage.removeItem('gengis.offline.addr');
    const c = await caches.open(cache);
    for (const u of strays.concat([keep])) await c.put(u, new Response('tile', { headers: { 'Content-Type': 'image/png' } }));
  }, [AREA, STRAYS, KEEP, CACHE]);
  expect(await cacheKeys(page), 'the old download is in the cache').toEqual(STRAYS.concat([KEEP]).sort());

  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.waitForFunction(() => localStorage.getItem('gengis.offline.addr') === '2');

  // None of what it stored is an address the app now asks that area for, so none of it is kept.
  const want = await areaUrls(page);
  expect(want.length, 'the area does have addresses of its own').toBeGreaterThan(3);
  expect(want, 'and the old download shares none of them').not.toContain(STRAYS[0]);
  expect(await cacheKeys(page), 'the strays are gone and the other base map\'s tile stayed').toEqual([KEEP]);

  // And it is said out loud, once.
  await expect(page.locator('#mb-toast'), 'the notice says how many need downloading again')
    .toHaveText('An offline area needs downloading again (Settings, Offline areas)');

  // What the user sees beside the area: a warning in place of its tile count and size.
  await page.locator('.tabs button[data-tab="settings"]').click();
  const panel = page.locator('#offlineSection');
  await expect(panel).toContainText('Harbor');
  await expect(panel, 'it asks to be downloaded again').toContainText('Download again: some tiles are missing');
  await expect(panel, 'and does not claim to hold tiles').not.toContainText('12 tiles');

  // The Re-download button beside it: the area is downloaded again, under the addresses the map asks for. Two
  // levels of it, so the re-download that follows has one to drop.
  await panel.locator('.area-item [data-act="refresh"]').click();
  const withData = page.locator('#oaData'); // (data layers are another spec's business: tiles only here)
  if (await withData.count()) await withData.uncheck();
  await page.locator('#oaMax').fill('12');
  await page.locator('#oaMax').dispatchEvent('input');
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart'), 'the dialog closes when the download is done').toHaveCount(0);
  await expect(panel, 'the warning is gone').not.toContainText('Download again');
  await expect(panel, 'and the area says what it holds').toContainText('tiles');
  expect(await page.evaluate(() => MB.offline.areas.map(a => [a.id, a.addr, !!a.stale, a.zMax])), 'one record, stamped and not flagged')
    .toEqual([[AREA.id, 2, false, 12]]);
  // Exactly what the new record covers is in the cache now, beside the tile of the base map the fix never changed.
  const two = await areaUrls(page);
  expect(two.length, 'the area it downloaded again has its addresses').toBeGreaterThan(3);
  expect(await cacheKeys(page)).toEqual(two.concat([KEEP]).sort());

  // The same area once more over a narrower range: the level it drops is taken out of the cache.
  await panel.locator('.area-item [data-act="refresh"]').click();
  if (await page.locator('#oaData').count()) await page.locator('#oaData').uncheck();
  await page.locator('#oaMax').fill('11');
  await page.locator('#oaMax').dispatchEvent('input');
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart'), 'the dialog closes again').toHaveCount(0);
  const one = await areaUrls(page);
  expect(one.length, 'the narrower area has fewer addresses').toBeLessThan(two.length);
  expect(await cacheKeys(page), 'the dropped level is gone with it').toEqual(one.concat([KEEP]).sort());
});

// A download reaching deeper than the view it was started from, on a provider whose rows count from the south: the
// old flip against the level on screen landed on a row the deeper level really has, of another place, and a server
// answered it with a real tile. Those are the bulk of what such an area left behind.
test('what an old area stored under a row counted from the south goes, and its own tiles do not', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);

  // The map was at zoom 11 and the area was downloaded to 12. Written out by hand: at level 11 the row flipped
  // against level 11 is the address the map asks for (rows 768-771 of 2047), and at level 12 the same flip gives
  // rows 2047 - 1537.. = 504-510, which level 12 has and the map never asks for.
  const right = ['https://tiles.example.com/tms/11/601/1279.png', 'https://tiles.example.com/tms/11/604/1276.png'];
  const wrong = ['https://tiles.example.com/tms/12/1202/510.png', 'https://tiles.example.com/tms/12/1209/504.png'];
  await page.evaluate(async ([area, right, wrong, cache]) => {
    localStorage.setItem('gengis.offline', JSON.stringify([area]));
    localStorage.removeItem('gengis.offline.addr');
    const c = await caches.open(cache);
    for (const u of right.concat(wrong)) await c.put(u, new Response('tile', { headers: { 'Content-Type': 'image/png' } }));
  }, [Object.assign({}, AREA, { basemap: 'custom:tms', basemapName: 'XYZ TMS rows', zMin: 11, zMax: 12 }), right, wrong, CACHE]);

  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.waitForFunction(() => localStorage.getItem('gengis.offline.addr') === '2');

  const want = await areaUrls(page);
  expect(right.every(u => want.includes(u)), 'the level the map was at was stored right').toBe(true);
  expect(wrong.some(u => want.includes(u)), 'and the deeper level was not').toBe(false);
  expect(await cacheKeys(page), 'so the deeper level goes and its own tiles stay').toEqual(right.slice().sort());
  expect(await page.evaluate(() => MB.offline.areas.map(a => !!a.stale)), 'the area asks to be downloaded again').toEqual([true]);
});

// The sequence that recorded an area as full while the cache held almost nothing: a delete, and a download asked for
// before its tiles had finished going. Everything that changes the cache waits its turn, so the record is the truth.
test('an area deleted and downloaded again at once is recorded as what the cache really holds', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);
  await page.evaluate(() => MB.setBasemap('custom:letters'));
  await page.waitForFunction(() => MB.state.basemap === 'custom:letters' && !MB.test.moving());

  const area = { name: 'Over and over', bounds: AREA.bounds, zMin: 11, zMax: 13 };
  const first = await page.evaluate(a => MB.offline.download(a).then(j => ({ done: j.done, failed: j.failed })), area);
  expect(first.failed, 'every tile of it was stored').toBe(0);
  expect(first.done, 'and there are a few hundred').toBeGreaterThan(50);

  const again = await page.evaluate(a => {
    const id = MB.offline.areas[0].id;
    const deleting = MB.offline.remove(id);            // not awaited: its tiles are still going when the next starts
    return MB.offline.download(a).then(async j => ({ said: await deleting, done: j.done, failed: j.failed }));
  }, area);
  expect(again.said, 'the delete went through').toBe('deleted');
  expect(again.failed).toBe(0);
  expect(again.done, 'the download stored every tile itself').toBe(first.done);
  expect(await page.evaluate(() => MB.offline.areas.map(a => a.tiles)), 'and the record says so').toEqual([again.done]);
  const held = await areaUrls(page);
  expect(await cacheKeys(page), 'the cache holds exactly what that area covers').toEqual(held);
  expect(held.length).toBe(again.done);
});

/* ---------------------------------------------------------------- downloading the view */

test('the dialog says how many tiles the view is and what they weigh, and that is what the cache holds', async ({ page }) => {
  await start(page, { tiles: true });
  await useProvider(page, 'custom:letters');
  await openDialog(page);
  await levels(page, 12, 14);

  const said = await promised(page);
  const n = tileCount(said);
  expect(n, 'the view is some tiles at three levels').toBeGreaterThan(10);
  // 22 KB a tile for anything but Esri's imagery, four times that where tiles are 512 px (js/offline.js,
  // KB_PER_TILE), written out here rather than asked of the app.
  expect(said['Estimated size'], 'and what they are expected to weigh').toBe(`~${(n * 22 / 1024).toFixed(1)} MB`);
  expect(said.Area, 'with the ground it covers').toMatch(/^[\d.,]+ \w+ × [\d.,]+ \w+$/);

  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart'), 'the dialog closes when the download is done').toHaveCount(0);
  await expect(page.locator('#mb-toast'), 'and it says what it saved').toContainText(`Offline area saved: ${n.toLocaleString()} tiles`);

  expect(await areas(page), 'one area, holding the tiles the dialog promised').toEqual([{ name: 'Area 1', tiles: n, zMin: 12, zMax: 14 }]);
  const keys = await cacheKeys(page);
  expect(keys.length, 'and the cache holds exactly that many').toBe(n);
  expect(keys, 'which are the addresses that area covers').toEqual(await areaUrls(page));
  await expect(page.locator('#offlineSection'), 'as the panel says beside it').toContainText(`${n.toLocaleString()} tiles`);
});

test('a volunteer-run server is capped, and a view over the cap cannot be started', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(() => MB.setBasemap('osm'));
  await page.waitForFunction(() => MB.state.basemap === 'osm');
  await still(page);
  await openDialog(page);
  await expect(dialog(page).locator('.note').first(), 'the cap is said before anything is downloaded')
    .toContainText('Volunteer-run server: capped at 3,000 tiles');

  await levels(page, 19, 19); // one level, deep enough that the view alone is more than the cap
  const over = await promised(page);
  expect(tileCount(over), 'the view at that level really is over the cap').toBeGreaterThan(3000);
  expect(over.Tiles, 'and the dialog says so beside the count').toContain('(over the 3,000 cap)');
  await expect(page.locator('#oaStart'), 'so there is nothing to start').toBeDisabled();

  await levels(page, 12, 13);
  const under = await promised(page);
  expect(tileCount(under), 'a range the server can be asked for').toBeLessThan(3000);
  expect(under.Tiles, 'is not flagged').not.toContain('cap');
  await expect(page.locator('#oaStart'), 'and can be downloaded').toBeEnabled();
  await dialog(page).locator('.btn[data-act="close"]').click(); // nothing is fetched from a community server here
  await expect(page.locator('#oaStart')).toHaveCount(0);
});

test('a download shows how far it has got, and canceled part-way leaves no area and no tiles', async ({ page }) => {
  await start(page, { tiles: true });
  const tiles = await holdTiles(page, '**/plain/**');
  await useProvider(page, 'custom:letters');
  await openDialog(page);
  await levels(page, 12, 16);
  const n = tileCount(await promised(page));
  expect(n, 'a few hundred tiles, so there is a middle to be caught in').toBeGreaterThan(100);

  tiles.hold(24); // the server answers two dozen more and then keeps the rest waiting
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaProgress'), 'the progress is shown as soon as it starts').toBeVisible();
  // How far it says it has got: the tiles it has, out of the area's own count.
  const progress = async () => {
    const said = (await page.locator('#oaStatus').textContent()) || '';
    const m = /^([\d,]+) \/ ([\d,]+) tiles/.exec(said);
    return m ? { done: tileCount({ Tiles: m[1] }), total: tileCount({ Tiles: m[2] }) } : null;
  };
  await expect.poll(() => progress().then(p => (p ? p.done : -1)), 'it says how many tiles are in').toBeGreaterThan(9);
  const far = await progress();
  expect(far.total, 'out of the whole area').toBe(n);
  expect(far.done, 'and it is nowhere near done').toBeLessThan(n);
  const width = await page.locator('#oaBar').evaluate(bar => bar.style.width);
  expect(Number.parseFloat(width), `the bar is part of the way along (${width})`).toBeGreaterThan(0);
  expect(Number.parseFloat(width), 'and not all of it').toBeLessThan(100);
  expect(await cacheExists(page), 'and what it has fetched is in the cache').toBe(true);
  expect((await cacheKeys(page)).length, 'some way short of the whole area').toBeGreaterThan(0);

  await dialog(page).locator('.btn[data-act="close"]').click(); // Cancel, mid-download
  await expect(page.locator('#mb-toast'), 'it says it was canceled').toHaveText('Download canceled');
  tiles.release();

  expect(await areas(page), 'a canceled download is no area').toEqual([]);
  await expect.poll(() => cacheExists(page), 'and nothing of it is left in the cache, not even the cache itself').toBe(false);
  await expect(page.locator('#offlineSection')).toContainText('Map tiles for a region, usable offline.');
});

/* ---------------------------------------------------------------- deleting one, and two over the same ground */

test('deleting the last area takes its tiles and the cache itself', async ({ page }) => {
  await start(page, { tiles: true });
  await useProvider(page, 'custom:letters');
  await openDialog(page);
  await levels(page, 12, 13);
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart')).toHaveCount(0);
  const stored = await cacheKeys(page);
  expect(stored.length, 'the area is in the cache').toBeGreaterThan(3);

  const panel = page.locator('#offlineSection');
  await panel.locator('.area-item [data-act="delete"]').click();
  await expect(question(page), 'a delete is asked about first').toContainText('Delete offline area "Area 1" and its cached tiles?');
  await question(page).locator('[data-yes]').click();
  await expect(page.locator('#mb-toast')).toHaveText('Offline area deleted');

  expect(await areas(page), 'the record is gone').toEqual([]);
  expect(await cacheExists(page), 'and so is every tile of it, with the cache it was the last area of').toBe(false);
  await expect(panel).toContainText('Map tiles for a region, usable offline.');
});

test('a second area over the same ground keeps the tiles they share when the first one goes', async ({ page }) => {
  await start(page, { tiles: true });
  await useProvider(page, 'custom:letters');
  // Two boxes that overlap: the dialog downloads the view, so these are asked for by the same call the dialog makes.
  const west = { name: 'West', bounds: [[40.5, -74.3], [40.9, -73.9]], zMin: 11, zMax: 12 };
  const east = { name: 'East', bounds: [[40.5, -74.1], [40.9, -73.7]], zMin: 11, zMax: 12 };
  const jobs = [];
  for (const area of [west, east]) {
    const job = await page.evaluate(a => MB.offline.download(a).then(j => ({ done: j.done, failed: j.failed })), area);
    expect(job.failed, `${area.name}: every tile of it was stored`).toBe(0);
    expect(job.done, `${area.name}: and there are some`).toBeGreaterThan(3);
    jobs.push(job);
  }

  const one = await areaUrls(page, 0), two = await areaUrls(page, 1);
  // Each area holds exactly the addresses it covers - the second one counting the tiles it shares with the first,
  // which were in the cache already and are its tiles too.
  expect(jobs[0].done, 'the first area stored every address it covers').toBe(one.length);
  expect(jobs[1].done, 'and the second one every address it covers, shared tiles and all').toBe(two.length);
  expect(await areas(page), 'as the records say').toMatchObject([{ name: 'West', tiles: one.length }, { name: 'East', tiles: two.length }]);
  const shared = one.filter(u => two.includes(u));
  expect(shared.length, 'the two areas really do cover some of the same tiles').toBeGreaterThan(0);
  expect(one.filter(u => !two.includes(u)).length, 'and each has tiles of its own').toBeGreaterThan(0);
  expect(await cacheKeys(page), 'the cache holds both areas, counting the shared tiles once')
    .toEqual(Array.from(new Set(one.concat(two))).sort());

  // The first one deleted: what the second still covers stays, whether or not the first covered it too.
  expect(await page.evaluate(() => MB.offline.remove(MB.offline.areas[0].id)), 'it was deleted').toBe('deleted');
  expect(await areas(page), 'the other area is still listed').toMatchObject([{ name: 'East' }]);
  expect(await cacheKeys(page), 'and the cache is exactly what it covers, shared tiles and all').toEqual(two);
  expect(two, 'the shared tiles among them').toEqual(expect.arrayContaining(shared));

  // Go to: the map goes to the area that is left, which is nowhere near where it was.
  const from = await view(page);
  expect(Math.abs(from.lng - (-73.9)), 'the map starts far from that area').toBeGreaterThan(20);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#offlineSection .area-item [data-act="goto"]').click();
  await still(page);
  const went = await view(page);
  expect(Math.abs(went.lat - 40.7), `the map is over the area now (${went.lat}, ${went.lng})`).toBeLessThan(0.1);
  expect(Math.abs(went.lng - (-73.9)), `the map is over the area now (${went.lat}, ${went.lng})`).toBeLessThan(0.1);
});

/* ---------------------------------------------------------------- the preload of the next level */

// Every address the page asked for outside itself, from a mark onwards (tiles.spec.js watches the same way).
function watchRequests(page) {
  const seen = [];
  page.on('request', r => { if (!/^https?:\/\/localhost(:\d+)?\//.test(r.url())) seen.push(r.url()); });
  return { mark: () => seen.length, since: at => seen.slice(at) };
}

test('the next zoom level is preloaded when that is switched on, and never from a volunteer-run server', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(ps => { MB.settings.providers = ps; MB.settings.prefetchTiles = 'on'; MB.saveSettings(); }, PROVIDERS);
  const watch = watchRequests(page);

  // The volunteer-run servers first: their usage policies ask for no bulk loading, so nothing of the level below the
  // view is asked for on any of them - not even when a round is asked for outright, which is how this waits for no
  // clock at all. Every one of the four, so that dropping one from the app's list is caught: the host or the path
  // each of them is asked at, one level below the view.
  const COMMUNITY = [['osm', 'tile.openstreetmap.org/15/'], ['hot', '/hot/15/'], ['topo', '.tile.opentopomap.org/15/'], ['cyclosm', '/cyclosm/15/']];
  const community = watch.mark();
  for (const [key, deeper] of COMMUNITY) {
    await page.evaluate(k => MB.setBasemap(k), key);
    await page.waitForFunction(k => MB.state.basemap === k, key);
    await still(page);
    await page.evaluate(() => MB.tilePrefetch.run());
    expect(watch.since(community).filter(u => u.includes(deeper)),
      `a round on ${key}, a volunteer-run server, fetches nothing`).toEqual([]);
  }

  // Then a provider of the user's own, at the same view: the center of it, one level in, is fetched - and this one
  // is left to start by itself, once the map has been still for a while.
  const own = watch.mark();
  await page.evaluate(() => MB.setBasemap('custom:letters'));
  await page.waitForFunction(() => MB.state.basemap === 'custom:letters');
  await still(page);
  await expect.poll(() => watch.since(own).filter(u => u.includes('/plain/15/')).length,
    { message: 'the level below the view is preloaded', timeout: 15000 }).toBeGreaterThan(3);
  for (const [key, deeper] of COMMUNITY) {
    expect(watch.since(community).filter(u => u.includes(deeper)), `and ${key} is still being left alone`).toEqual([]);
  }

  // Switched off, a round asks for nothing below the view at all, on anyone's server. The round that is running has
  // to be over first: its own last tiles would otherwise arrive after the mark below and read as a round that should
  // never have started.
  await page.waitForFunction(() => !MB.tilePrefetch.running && !MB.tilePrefetch.inflight.size);
  await page.evaluate(() => { MB.settings.prefetchTiles = 'off'; MB.saveSettings(); });
  const off = watch.mark();
  await page.evaluate(() => MB.test.setView(40.2, -100.2, 14));
  await still(page);
  await page.evaluate(() => MB.tilePrefetch.run());
  await expect.poll(() => watch.since(off).filter(u => u.includes('/plain/14/')).length,
    { message: 'the view\'s own tiles are fetched at the new place', timeout: 15000 }).toBeGreaterThan(3);
  expect(watch.since(off).filter(u => u.includes('/plain/15/')), 'and none from the level below it').toEqual([]);
});

/* ---------------------------------------------------------------- the data layers of a tilted view */

// A feature service of the user's own, the one data layer on, answered here with nothing in it.
async function onlyService(page) {
  const url = new URL(page.url()).origin + '/__e2e/arcgis/offline/FeatureServer/0';
  await page.route(url + '**', route => {
    const box = new URL(route.request().url()).searchParams.get('geometry');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(box ? { type: 'FeatureCollection', features: [] } : { name: 'Pads' }) });
  });
  await page.evaluate(url => {
    MB.settings.dataServices = [{ id: 'pads', name: 'Pads <b>', url, color: '#ff44aa', minZoom: 8 }];
    MB.saveSettings();
    MB.data.buildSets();
    MB.data.catalog().forEach(ds => { ds.enabled = ds.def.id === 'custom:pads'; });
  }, url);
}

test('an area of a tilted view holds the data of everything on the screen, and says when it cannot', async ({ page }) => {
  await start(page, { tiles: true });
  await useProvider(page, 'custom:letters');
  await onlyService(page);
  await page.evaluate(() => { MB.test.setView(40, -100, 10); MB.test.setCamera(0, 60); });
  await still(page);
  await openDialog(page);
  await levels(page, 10, 10);
  await expect(page.locator('#oaData')).toBeChecked();
  expect(Object.keys(await promised(page)), 'all of it fits, so nothing is said').not.toContain('Data');
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart')).toHaveCount(0);
  // more than the 26 that were stored whatever the size of the area, and every cell of the box around the view
  const held = await page.evaluate(() => {
    const [[s, w], [n, e]] = MB.offline.areas[0].bounds, whole = (a, b) => Math.ceil(b / 0.5) - Math.floor(a / 0.5);
    return { cells: MB.offline.areas[0].dataCells, want: whole(s, n) * whole(w, e) };
  });
  expect(held.want, 'the view takes more cells than that').toBeGreaterThan(26);
  expect(held.cells).toBe(held.want);

  // farther out it takes more than a download may ask for: the dialog names the layer, unless its data is left out
  await page.evaluate(() => { MB.test.setView(40, -100, 8); MB.test.setCamera(0, 60); });
  await still(page);
  await openDialog(page);
  await levels(page, 8, 8);
  expect((await promised(page)).Data).toBe('Stored only around the middle, zoom in for a smaller area: Pads <b>');
  await page.locator('#oaData').uncheck();
  expect(Object.keys(await promised(page))).not.toContain('Data');

  // what is stored of it is the ground around the middle of the view, not the south end of the box
  await page.locator('#oaData').check();
  await page.evaluate(() => {
    window.stored = [];
    const load = MB.data.loadCell;
    MB.data.loadCell = function (ds, cell, level) { if (MB.offline.job) window.stored.push(cell.bounds.getCenter()); return load.call(this, ds, cell, level); };
  });
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart')).toHaveCount(0);
  const far = await page.evaluate(() => window.stored.map(c => Math.hypot(c.lat - 40, (c.lng + 100) * Math.cos(40 * Math.PI / 180))));
  expect(far.length).toBe(200);
  // (200 half-degree cells there are a disc of 3.5 degrees around it; the box cuts a little off its foot)
  expect(Math.max(...far), 'none of them is far from the middle').toBeLessThan(5);
});
