// The two hooks the performance runs lean on (js/testhooks.js): how much of the drawing is in the view, and how many
// aircraft the live feed has drawn. Every other hook is pinned by the spec that uses it; these two are read by
// tests/perf, which measures rather than checks - a hook of theirs that answered wrongly would not fail anything
// there, it would quietly make every number a measurement of the wrong thing (a pan over an empty view reads as a
// fast map). So they are pinned here, in the suite, where the next engine's bodies for them have to pass too.
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, addFeature, still } = require('./support/app');

guard(test);

const objects = page => page.evaluate(() => MB.test.objects());
const inView = page => page.evaluate(() => MB.test.inView());
const aircraft = page => page.evaluate(() => MB.test.aircraft());

test('what is in the view is counted, and nothing else', async ({ page }) => {
  await start(page);

  // Three objects on the map, and one on the other side of the world.
  await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 420, y: 320 }] });
  await addFeature(page, { type: 'polygon', points: [{ x: 500, y: 250 }, { x: 620, y: 250 }, { x: 560, y: 350 }] });
  await addFeature(page, { type: 'marker', at: { x: 400, y: 420 } });
  await page.evaluate(() => { MB.restoreFeature({ type: 'marker', latlng: [-33.86, 151.21], style: MB.deepClone(MB.currentStyle) }); MB.commit('far away'); });

  expect(await objects(page), 'four objects in the project').toBe(4);
  expect(await inView(page), 'and three of them in the view').toBe(3);

  // The view moved away: the same four objects, none of them on screen.
  await page.evaluate(() => MB.test.setView(10, 20, 14));
  await still(page);
  expect(await objects(page), 'the project is as it was').toBe(4);
  expect(await inView(page), 'and nothing of it is in the view').toBe(0);

  // The view back where they are, and the one on the other side of the world now alone on screen.
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await still(page);
  expect(await inView(page), 'the three are in the view again').toBe(3);
  await page.evaluate(() => MB.test.setView(-33.86, 151.21, 14));
  await still(page);
  expect(await inView(page), 'and from the other side of the world, the one that is there').toBe(1);

  // A hidden layer is not drawn, so nothing of it is in the view either, wherever the view is.
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await still(page);
  await page.evaluate(() => { MB.setLayerVisible(MB.activeLayer().id, false); MB.commit('layer visibility'); });
  await page.waitForFunction(() => MB.test.objects() === 4);
  expect(await inView(page), 'a hidden layer puts nothing in the view').toBe(0);
  await page.evaluate(() => { MB.setLayerVisible(MB.activeLayer().id, true); MB.commit('layer visibility'); });
  expect(await inView(page), 'and showing it again puts them back').toBe(3);
});

// Two aircraft over the view and one far away, answered from the app's own origin (as live.spec.js does).
const AIRCRAFT = [
  { hex: 'a00001', flight: 'HOOK1', lat: 40.005, lon: -100.02, alt_baro: 35000, gs: 0, track: 90, category: 'A5', seen: 0, seen_pos: 0 },
  { hex: 'a00002', flight: 'HOOK2', lat: 39.995, lon: -99.98, alt_baro: 1200, gs: 0, track: 180, category: 'A7', seen: 0, seen_pos: 0 },
  { hex: 'a00003', flight: 'FARAWAY', lat: 50, lon: -100, alt_baro: 10000, gs: 0, track: 0, category: 'A3', seen: 0, seen_pos: 0 }
];

test('the aircraft drawn on the map are counted', async ({ page }) => {
  await start(page);
  const feed = new URL(page.url()).origin + '/__e2e/aircraft.json';
  await page.route(feed, route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ now: Date.now() / 1000, aircraft: AIRCRAFT })
  }));

  expect(await aircraft(page), 'nothing is drawn before a receiver is connected').toBe(0);

  await page.locator('.tabs button[data-tab="data"]').click();
  const item = page.locator('[data-adsb="dump1090"]');
  await item.locator('.adsb-url').fill(feed);
  await item.locator('.adsb-url').press('Enter');
  await expect(item.locator('input[data-act="adsb-toggle"]'), 'the receiver is on').toBeChecked();

  // The two over the view are drawn; the one a thousand kilometers north is not.
  await expect.poll(() => aircraft(page), { message: 'the aircraft over the view are drawn', timeout: 30000 }).toBe(2);
  expect(await page.evaluate(() => MB.test.objects()), 'and none of them is an object of the project').toBe(0);

  // Switched off, nothing of theirs is left on the map.
  await item.locator('input[data-act="adsb-toggle"]').uncheck();
  await expect.poll(() => aircraft(page), { message: 'switched off, none is drawn', timeout: 15000 }).toBe(0);
});
