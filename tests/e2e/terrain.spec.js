// Relief shading in a real browser: nothing asked for until it is switched on, the ground shaded over the base map and
// under the drawing, gone without a trace when switched off, brought back by the project that was saved with it and by
// a second visit with no connection, and credited on the map and in an exported picture. (Run with: npm run e2e)
//
// The service is answered from this file with a tile built here (support/ramp.js): a slope, so that shading shows.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still } = require('./support/app');
const { rampPng } = require('./support/ramp');

guard(test);

const HOST = 'https://tiles.mapterhorn.com/**';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
const credits = page => page.locator('[data-mb="credits"]');
const relief = page => page.evaluate(() => MB.test.relief());
const OFF = { layers: 0, sources: 0, onBase: false }, ON = { layers: 1, sources: 1, onBase: true };

// Answers with the list of what was asked for. net.down: no connection.
async function service(page, net) {
  const asked = [];
  await page.route(HOST, route => {
    asked.push(route.request().url());
    return net && net.down ? route.abort('failed') : route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: rampPng(512) });
  });
  return asked;
}
async function tick(page, on) {
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setRelief').setChecked(on);
}
// A piece of the map with nothing but the map in it, as the screen shows it.
async function ground(page) {
  await still(page);
  const b = await page.locator('#map').boundingBox();
  return (await page.screenshot({ clip: { x: Math.round(b.x + b.width / 2) - 60, y: Math.round(b.y + b.height / 2) - 60, width: 120, height: 120 } })).toString('base64');
}
const shows = (page, was, what) => expect.poll(() => ground(page), { message: what, timeout: 15000 }).toBe(was);
const changes = (page, was, what) => expect.poll(() => ground(page), { message: what, timeout: 15000 }).not.toBe(was);
// The connection as the page is told of it.
const online = page => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('off until it is switched on; on, the ground is shaded and credited; off again, nothing is left', async ({ page }) => {
  await start(page, { tiles: true });
  const asked = await service(page);
  expect(await relief(page)).toEqual(OFF);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await expect(page.locator('#setReliefHint'), 'who is contacted is said before it is ticked').toContainText('tiles.mapterhorn.com');
  await expect(page.locator('#setRelief')).not.toBeChecked();
  const plain = await ground(page);
  expect(asked, 'not one request').toEqual([]);

  await tick(page, true);
  await changes(page, plain, 'the ground is shaded');
  expect(await relief(page)).toEqual(ON);
  asked.forEach(u => expect(u).toMatch(/^https:\/\/tiles\.mapterhorn\.com\/\d+\/\d+\/\d+\.webp$/));
  expect(asked.length).toBeGreaterThan(0);
  expect(new Set(asked).size, 'each tile once').toBe(asked.length);
  expect(asked.length, 'the ground in view and no more').toBeLessThanOrEqual(16);
  await expect(credits(page)).toContainText('Mapterhorn, Copernicus GLO-30');

  // another base map goes under it
  await page.evaluate(() => MB.setBasemap('osm'));
  await still(page);
  expect(await relief(page)).toEqual(ON);
  await page.evaluate(() => MB.setBasemap('esriSat'));

  await tick(page, false);
  await shows(page, plain, 'the map is as it was');
  expect(await relief(page)).toEqual(OFF);
  await expect(credits(page)).not.toContainText('Mapterhorn');
});

test('it is saved with the project: another project is without it, and opening this one brings it back', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page);
  await tick(page, true);
  const file = await page.evaluate(() => MB.serializeProject());
  expect(file.terrain).toEqual({ relief: true });
  await page.evaluate(() => MB.newProject());
  expect(await relief(page)).toEqual(OFF);
  await expect(page.locator('#setRelief'), 'and the switch says so').not.toBeChecked();
  await page.evaluate(p => MB.loadProject(p), file);
  expect(await relief(page)).toEqual(ON);
  await expect(page.locator('#setRelief')).toBeChecked();
});

test('a second visit with no connection is shaded from this device; new ground is shaded once back online', async ({ page }) => {
  await start(page, { tiles: true });
  const net = { down: false }, asked = await service(page, net);
  const plain = await ground(page);
  await tick(page, true);
  await changes(page, plain, 'shaded');
  await still(page);
  const shaded = await ground(page);
  net.down = true;
  asked.length = 0;
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await shows(page, shaded, 'the same picture as before');
  expect(asked, 'not one request').toEqual([]);

  await page.evaluate(() => MB.test.setView(44, -104, 14));
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await still(page);
  const bare = await ground(page);
  net.down = false;
  await online(page);
  await changes(page, bare, 'the new ground is shaded');
});

test('an exported picture is credited for the relief in it', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page);
  await tick(page, true);
  await page.evaluate(() => {
    window.drawnText = [];
    const proto = CanvasRenderingContext2D.prototype, was = proto.fillText;
    proto.fillText = function (text) { window.drawnText.push(String(text)); return was.apply(this, arguments); };
    // the saving of the file is stopped at its last click: a test leaves nothing in anybody's Downloads folder
    window.savedFiles = [];
    const anchor = HTMLAnchorElement.prototype, click = anchor.click;
    anchor.click = function () {
      if (this.hasAttribute('download')) { window.savedFiles.push(this.getAttribute('download')); return undefined; }
      return click.apply(this, arguments);
    };
  });
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="export"]').click();
  await page.locator('#exportDialog [data-k="scale"][data-v="1"]').click();
  await page.locator('#exportDialog [data-act="export"]').click();
  await expect(page.locator('#mb-toast.show')).toContainText('Exported ');
  expect(await page.evaluate(() => window.savedFiles)).toHaveLength(1);
  expect((await page.evaluate(() => window.drawnText)).join(' | ')).toContain('Mapterhorn, Copernicus GLO-30');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  test('the switch is there and fits', async ({ page }) => {
    await start(page, { tiles: true });
    await service(page);
    await page.evaluate(() => { document.body.classList.contains('panel-hidden') && MB.togglePanel && MB.togglePanel(); });
    await page.evaluate(() => document.querySelector('.tabs button[data-tab="settings"]').click());
    const box = page.locator('#terrainSection');
    expect(await box.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await page.evaluate(() => document.getElementById('setRelief').click());
    expect(await relief(page)).toEqual(ON);
  });
});
