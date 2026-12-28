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

// Answers with the list of what was asked for. net: { down } no connection, { error } a server in trouble, { hang } no
// answer at all.
async function service(page, net) {
  const asked = [];
  await page.route(HOST, route => {
    asked.push(route.request().url());
    if (net && net.hang) return undefined;
    if (net && net.error) return route.fulfill({ status: 503, headers: CORS, body: 'busy' });
    return net && net.down ? route.abort('failed') : route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: rampPng(512) });
  });
  return asked;
}
async function tick(page, on) {
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setRelief').setChecked(on);
}
// A piece of the map with nothing but the map in it, as the screen shows it once nothing on it changes any more (the
// app's opening picture fades over it for a moment).
async function ground(page) {
  await still(page);
  await page.waitForFunction(() => MB.test.baseMapIn());
  const b = await page.locator('#map').boundingBox();
  const clip = { x: Math.round(b.x + b.width / 2) - 60, y: Math.round(b.y + b.height / 2) - 60, width: 120, height: 120 };
  for (let last = '', same = 0; ;) {
    const now = (await page.screenshot({ clip })).toString('base64');
    same = now === last ? same + 1 : 0;
    if (same === 2) return now;
    last = now;
    await page.waitForTimeout(100);
  }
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

for (const [where, size] of [['on a desktop', { width: 1280, height: 800 }], ['on a phone', { width: 360, height: 640 }], ['on a phone held sideways', { width: 640, height: 360 }]]) {
  test('relief and 3D are switched from the map itself, ' + where, async ({ page }) => {
    await page.setViewportSize(size);
    await start(page, { tiles: true });
    await service(page);
    const btn = page.locator('#terrainBtn'), menu = page.getByRole('menu', { name: 'Terrain' });
    const item = name => menu.getByRole('menuitemcheckbox', { name });
    await expect(btn).toHaveAttribute('title', 'Terrain: off');
    await expect(menu).toBeHidden();
    await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    await expect(menu, 'who is contacted is said before anything is').toContainText('tiles.mapterhorn.com');
    const m = await menu.boundingBox(), b = await btn.boundingBox(), map = await page.locator('#map').boundingBox();
    expect(m.x >= map.x && m.y >= map.y && m.x + m.width <= b.x && m.y + m.height <= map.y + map.height, 'whole, beside the button').toBe(true);
    if (size.width <= 640) expect(Math.min(b.width, b.height, (await item('3D terrain').boundingBox()).height)).toBeGreaterThanOrEqual(40);

    await item('Relief shading').click();
    await expect(item('Relief shading')).toHaveAttribute('aria-checked', 'true');
    await expect(item('3D terrain')).toHaveAttribute('aria-checked', 'false');
    await item('3D terrain').click();
    await expect(btn).toHaveAttribute('title', 'Terrain: Relief shading, 3D terrain');
    await page.waitForFunction(() => MB.test.camera().pitch === 50);
    expect(await page.evaluate(() => MB.serializeProject().terrain)).toEqual({ relief: true, threeD: true });

    // by the keyboard, and Escape gives the button back
    await expect(item('3D terrain')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(item('Relief shading')).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(btn).toBeFocused();
    await btn.click();
    await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2);
    await expect(menu, 'and a press beside it closes it').toBeHidden();
  });
}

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

test('a service that does not answer holds up no base map', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1300 });
  await start(page, { tiles: true });
  const asked = await service(page, { hang: true });
  await tick(page, true);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  const took = await page.evaluate(async () => {
    const t = performance.now(), wait = ms => new Promise(r => setTimeout(r, ms));
    MB.setBasemap('osm');
    MB.test.setView(20, 20, 12);
    await wait(100);
    for (let n = null; n === null || n.asked < 20 || n.got < n.asked - n.canceled; await wait(50)) { n = MB.test.baseMapTally(); if (performance.now() - t > 25000) break; }
    return performance.now() - t;
  });
  expect(took, 'a stalled tile is given up after 15 s').toBeLessThan(8000);
  expect(asked.length, 'and the service is not flooded meanwhile').toBeLessThanOrEqual(14);
});

test('tiles a server in trouble did not give are asked for again by themselves', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(() => MB.test.reliefAgain(700));
  const net = { error: true }, asked = await service(page, net), plain = await ground(page);
  await tick(page, true);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(await ground(page)).toBe(plain);
  net.error = false;
  await changes(page, plain, 'shaded, with nothing touched');
  await still(page);
  await page.waitForTimeout(300);
  const n = asked.length;
  await page.waitForTimeout(1800);
  expect(asked.length, 'all there: nothing more is asked for').toBe(n);
});

test('switched while the graphics context is lost, relief is as wanted when it is back', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page);
  await tick(page, true);
  await page.evaluate(() => MB.test.withoutGraphics(() => MB.terrain.setRelief(false)));
  expect(await relief(page)).toEqual(OFF);
  await page.evaluate(() => MB.test.withoutGraphics(() => MB.terrain.setRelief(true)));
  await expect.poll(() => relief(page)).toEqual(ON);
});

// The picture as the Export dialog makes it; the saving of the file is stopped at its last click, because a test leaves
// nothing in anybody's Downloads folder. Answers with the words drawn on it and the line the dialog ends with.
async function exported(page) {
  await page.evaluate(() => {
    window.drawnText = [];
    const proto = CanvasRenderingContext2D.prototype, was = proto.fillText;
    proto.fillText = function (text) { window.drawnText.push(String(text)); return was.apply(this, arguments); };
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
  await expect(page.locator('#mb-toast.show')).toContainText('Exported ', { timeout: 20000 });
  expect(await page.evaluate(() => window.savedFiles)).toHaveLength(1);
  return { words: (await page.evaluate(() => window.drawnText)).join(' | '), line: await page.locator('.export-status').textContent() };
}

test('an exported picture waits for the relief and is credited for it', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page);
  await tick(page, true);
  const got = await exported(page);
  expect(got.words).toContain('Mapterhorn, Copernicus GLO-30');
  expect(got.line).toMatch(/^Saved: /);
  expect(got.line).not.toContain('relief');
});

test('an exported picture of standing ground is whole, credited, and leaves the ground as it was', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page);
  await page.evaluate(() => { MB.terrain.setThreeD(true); MB.test.setCamera(0, 50); });
  await page.waitForFunction(() => MB.test.ground().up && MB.test.ground().high > 500 && MB.test.ground().whole);
  await still(page);
  const was = await page.evaluate(() => MB.test.eye());
  const made = await exported(page);
  expect(made.words).toContain('Mapterhorn, Copernicus GLO-30');
  expect(made.line).not.toContain('did not load');
  await still(page);
  expect(await page.evaluate(() => MB.test.ground())).toMatchObject({ up: true, held: false });
  expect((await page.evaluate(() => MB.test.eye())).up).toBeCloseTo(was.up, 0);
});

for (const threeD of [false, true]) {
  test(`one base map tile refused at once, the others late: a picture ${threeD ? 'of standing ground' : 'with relief'} waits for them, and says that one is missing`, async ({ page }) => {
    await start(page, { tiles: true });
    await service(page);
    await page.evaluate(up => { if (up) { MB.terrain.setThreeD(true); MB.test.setCamera(0, 50); } else MB.terrain.setRelief(true); }, threeD);
    await page.waitForFunction(() => MB.test.baseMapIn());
    let n = 0;
    const late = [];
    await page.route(url => !/^https?:\/\/localhost|mapterhorn/.test(url.href), async route => {
      if (n++ === 0) return route.abort();
      await new Promise(r => setTimeout(r, 1200));
      late.push(Date.now());
      return route.fallback();
    });
    await page.evaluate(() => MB.test.setView(41, -101, 14));
    const made = await exported(page);
    expect(late.length, 'the others were there by then').toBeGreaterThan(5);
    expect(made.line).toContain('some of the map tiles did not load');
    expect(made.line).not.toContain('some of the terrain');
    expect(await page.evaluate(() => MB.test.baseMapIn())).toBe(true);
  });
}

test('an exported picture that lacks some of the relief says so', async ({ page }) => {
  await start(page, { tiles: true });
  await service(page, { error: true });
  await tick(page, true);
  expect((await exported(page)).line).toContain('some of the terrain did not load');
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
