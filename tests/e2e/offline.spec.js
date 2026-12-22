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
  id: 'old-area', name: 'Harbour', bounds: [[40.5, -74.3], [40.9, -73.7]], zMin: 11, zMax: 11,
  basemap: 'custom:big512', basemapName: 'XYZ 512 px tiles', tiles: 12, failed: 0, bytes: 1200000, dataCells: 0, created: 1700000000000
};
// Tiles as that download stored them: the columns and rows of zoom 11's own grid (601-604 by 768-771 over this
// ground), labeled with level 10 - where the map asks for columns 300-302 by rows 384-385. Written out here by
// hand, not worked out by anything under test.
const STRAYS = ['https://tiles.example.com/hd/10/601/768.png', 'https://tiles.example.com/hd/10/604/771.png'];
// A tile of a base map the fix never changed, on the same host: it must still be there afterwards.
const KEEP = 'https://tiles.example.com/zone/10/301/770.png';

const cacheKeys = page => page.evaluate(name => caches.open(name).then(c => c.keys()).then(ks => ks.map(r => r.url).sort()), CACHE);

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
  const want = await page.evaluate(() => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[0]) || [])).sort());
  expect(want.length, 'the area does have addresses of its own').toBeGreaterThan(3);
  expect(want, 'and the old download shares none of them').not.toContain(STRAYS[0]);
  expect(await cacheKeys(page), 'the strays are gone and the other base map\'s tile stayed').toEqual([KEEP]);

  // What the user sees beside the area: a warning in place of its tile count and size.
  await page.locator('.tabs button[data-tab="settings"]').click();
  const panel = page.locator('#offlineSection');
  await expect(panel).toContainText('Harbour');
  await expect(panel, 'it asks to be downloaded again').toContainText('Download again: the map cannot find these tiles');
  await expect(panel, 'and does not claim to hold tiles').not.toContainText('12 tiles');

  // The Re-download button beside it: the area is downloaded again, under the addresses the map asks for.
  await panel.locator('.area-item [data-act="refresh"]').click();
  const withData = page.locator('#oaData'); // (data layers are another spec's business: tiles only here)
  if (await withData.count()) await withData.uncheck();
  await page.locator('#oaStart').click();
  await expect(page.locator('#oaStart'), 'the dialog closes when the download is done').toHaveCount(0);
  await expect(panel, 'the warning is gone').not.toContainText('Download again');
  await expect(panel, 'and the area says what it holds').toContainText('tiles');
  expect(await page.evaluate(() => MB.offline.areas.map(a => [a.id, a.addr, !!a.stale])), 'one record, stamped and not flagged')
    .toEqual([[AREA.id, 2, false]]);
  // Exactly what the new record covers is in the cache now, beside the tile of the base map the fix never changed.
  const now = await page.evaluate(() => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[0]) || [])).sort());
  expect(now.length, 'the area it downloaded again has its addresses').toBeGreaterThan(3);
  expect(await cacheKeys(page)).toEqual(now.concat([KEEP]).sort());
});
