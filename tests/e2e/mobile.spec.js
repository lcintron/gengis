// The app on a phone (this spec runs in the "mobile" project only): the side panel as a sheet over the map, the map
// still filling its area after the window changes, the zoom buttons out of the way and the map's own buttons large
// enough for a finger, drawing a rectangle with a finger and by tapping, and the toolbar moved to the other side.
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, touchDrag, tool, features } = require('./support/app');

guard(test);

// What the map holds its size to be, and what its element really is: a map told nothing of a resize goes on drawing
// for the size it had.
const fitted = page => page.evaluate(() => {
  const el = document.getElementById('map'), s = MB.test.size();
  return { map: s, element: { x: el.clientWidth, y: el.clientHeight } };
});
const boxOf = (page, sel) => page.locator(sel).boundingBox();
const sheet = page => page.locator('#sidebar');

test('the side panel starts out of the way and opens as a sheet over the map', async ({ page }) => {
  await start(page);
  await expect(sheet(page), 'a phone opens with the map, not the panel').toBeHidden();
  const mapBox = await boxOf(page, '#map');
  const opened = await fitted(page);
  expect(opened.map, 'the map draws for the whole of its element').toEqual(opened.element);

  await page.locator('#sidebarToggle').click();
  await expect(sheet(page)).toBeVisible();
  const box = await sheet(page).boundingBox(), view = page.viewportSize();
  expect(Math.round(box.width), 'a sheet across the width of the screen').toBe(view.width);
  expect(Math.round(box.y + box.height), 'resting on the bottom of the screen').toBe(view.height);
  expect(box.height, 'more than half the screen tall').toBeGreaterThan(view.height * 0.4);

  // it lies over the map: the map is not resized under it, and still fits what it has
  expect(await boxOf(page, '#map'), 'the map keeps its place under the sheet').toEqual(mapBox);
  const sizes = await fitted(page);
  expect(sizes.map, 'and the size it draws for').toEqual(sizes.element);

  await page.locator('#sheetClose').click();
  await expect(sheet(page)).toBeHidden();
  const closed = await fitted(page);
  expect(closed.map, 'and still does with the sheet away again').toEqual(closed.element);
});

test('the sheet is dragged taller from its handle and the map still fills its area', async ({ page }) => {
  await start(page);
  await page.locator('#sidebarToggle').click();
  const before = (await sheet(page).boundingBox()).height;

  // the handle at the top of the sheet: dragged, or moved with the arrow keys
  await page.locator('#sidebarGrip').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await sheet(page).boundingBox()).height, { message: 'the sheet is taller' }).toBeGreaterThan(before + 20);
  const sizes = await fitted(page);
  expect(sizes.map, 'and the map still draws for the area it has').toEqual(sizes.element);

  // Home gives the sheet its own height back
  await page.keyboard.press('Home');
  await expect.poll(async () => Math.round((await sheet(page).boundingBox()).height)).toBe(Math.round(before));
});

test('turned sideways the map is fitted to its new size, and a panel beside it takes its share', async ({ page }) => {
  await start(page);
  const portrait = await fitted(page);
  expect(portrait.map).toEqual(portrait.element);

  // the phone turned: the window is another size and the map must follow it
  await page.setViewportSize({ width: 915, height: 412 });
  await expect.poll(async () => { const f = await fitted(page); return f.map.x === f.element.x && f.map.y === f.element.y; },
    { message: 'the map fills its area again' }).toBe(true);
  const wide = await fitted(page);
  expect(wide.map.x, 'and that area is the width of the screen').toBeGreaterThan(portrait.map.x);

  // this wide the panel is a column beside the map, not a sheet: the map gives up the room and refits
  await page.locator('#sidebarToggle').click();
  await expect(sheet(page)).toBeVisible();
  await expect.poll(async () => (await fitted(page)).element.x, { message: 'the map is narrower beside the panel' }).toBeLessThan(wide.element.x - 100);
  await expect.poll(async () => { const f = await fitted(page); return f.map.x === f.element.x && f.map.y === f.element.y; },
    { message: 'and draws for the width it has left' }).toBe(true);
});

test('the zoom buttons are out of the way on a phone, and the map\'s own buttons take a finger', async ({ page }) => {
  await start(page);
  await expect(page.locator('[data-mb-act="zoom-in"]'), 'pinching is what zooms here').toBeHidden();
  await expect(page.locator('[data-mb-act="zoom-out"]')).toBeHidden();

  // the location button is a target a finger can hit
  const locate = page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)');
  const box = await locate.boundingBox();
  expect(box.width, 'wide enough to tap').toBeGreaterThanOrEqual(40);
  expect(box.height, 'and tall enough').toBeGreaterThanOrEqual(40);
});

test('a finger drags out a rectangle, and tapping twice still draws one', async ({ page }) => {
  await start(page);
  await tool(page, 'rectangle');
  await page.evaluate(() => MB.rectDraw.setMode('corner'));

  // a finger drawn across the map: press where it starts, lift where it ends
  await touchDrag(page, { x: 120, y: 300 }, { x: 300, y: 460 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const first = (await features(page))[0];
  expect(first.type).toBe('rectangle');
  const corners = await page.evaluate(i => MB.test.vertices(i), first.id);
  const span = { w: Math.max(...corners.map(c => c.x)) - Math.min(...corners.map(c => c.x)), h: Math.max(...corners.map(c => c.y)) - Math.min(...corners.map(c => c.y)) };
  expect(Math.abs(span.w - 180), 'as wide as the finger travelled').toBeLessThanOrEqual(4);
  expect(Math.abs(span.h - 160), 'and as tall').toBeLessThanOrEqual(4);

  // and a tap, then another, draws one as it always did (the gesture above swallows the clicks of the moment after
  // it, its own lift among them: the taps come once that is over)
  await page.waitForFunction(() => Date.now() > MB.drawDrag.swallow);
  const m = await boxOf(page, '#map');
  await page.touchscreen.tap(m.x + 120, m.y + 520);
  await page.touchscreen.tap(m.x + 280, m.y + 620);
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  expect((await features(page))[1].type).toBe('rectangle');
});

test('the toolbar moves to the other side of the map and takes the map\'s buttons with it', async ({ page }) => {
  await start(page);
  const map = await boxOf(page, '#map'), middle = map.x + map.width / 2;
  const toolbar = await boxOf(page, '#toolbar');
  const locate = page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)');
  expect(toolbar.x, 'the tools down the left edge to begin with').toBeLessThan(middle);
  expect((await locate.boundingBox()).x, 'and the map\'s own buttons on the right').toBeGreaterThan(middle);

  await page.locator('#sidebarToggle').click(); // the setting is in the panel, which starts out of the way here
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#interfaceSection [data-tb-side="right"]').click();
  await page.locator('#sheetClose').click();
  await expect(page.locator('#mapwrap')).toHaveClass(/tb-right/);
  await expect.poll(async () => (await boxOf(page, '#toolbar')).x, { message: 'the tools moved to the right edge' }).toBeGreaterThan(middle);
  await expect.poll(async () => (await locate.boundingBox()).x, { message: 'and the map\'s buttons to the left one' }).toBeLessThan(middle);
});
