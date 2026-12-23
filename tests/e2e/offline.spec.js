// Offline areas in a real browser, against the browser's own Cache Storage: an area that was downloaded before the
// tile addresses were fixed stored its tiles where the map never looks for them, so the app says so beside that area
// and takes those tiles out of the cache - once per device - and the Re-download button beside it puts the area
// right. The addresses themselves are pinned in tiles.spec.js; what is checked here is what a user sees and what is
// left in the cache. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { guard, start } = require('./support/app');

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
// What an area holds now, by its own addressing, as the app would ask for it.
const areaUrls = (page, i) => page.evaluate(n => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[n]) || [])).sort(), i || 0);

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
