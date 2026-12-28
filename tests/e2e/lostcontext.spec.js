// The graphics context taken away and given back, as a phone does to an app in the background, in a real browser: what
// was changed meanwhile is on the map afterwards, nothing is raised, and what was going on goes on.
// (Run with: npm run e2e. The context that never comes back is in noengine.spec.js.)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still, at, drag, tool, addFeature, features, near, view } = require('./support/app');

guard(test);

const lose = page => page.evaluate(() => MB.test.loseEngineContext());
const giveBack = page => page.evaluate(() => MB.test.giveEngineContextBack());
const pixel = (page, p) => page.evaluate(q => MB.test.mapPixel(q.x, q.y), p);
const box = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const FILLED = color => ({ color, fillColor: color, fillOpacity: 1, opacity: 1, fill: true, weight: 2 });
const RED = [255, 0, 0], BLUE = [0, 0, 255];
// Green tiles over the map's own background (support/app.js).
const isTile = px => px[1] > 100 && px[0] < 40 && px[2] < 40;
const shape = (page, x, y, color) => addFeature(page, { type: 'polygon', points: box(x, y, 80), style: FILLED(color) });
// The map drawn whole: every tile in, and what was changed last drawn too.
async function settled(page) {
  await still(page);
  await page.waitForFunction(() => MB.test.baseMapIn());
  await page.evaluate(() => new Promise(r => setTimeout(r, 400)));
}
const wrongTiles = page => page.evaluate(() => MB.test.baseMapTold().length);

test('what is changed while the graphics context is lost is on the map when it is back', async ({ page }) => {
  await start(page, { tiles: true });
  const moved = await shape(page, 300, 200, '#ff0000'), gone = await shape(page, 450, 200, '#ff0000');
  await settled(page);
  expect(await pixel(page, { x: 340, y: 240 })).toEqual(RED);

  await lose(page);
  await page.evaluate(([a, b]) => {
    MB.test.shiftShape(a, 0, 150);
    MB.removeFeature(b);
  }, [moved, gone]);
  await shape(page, 600, 200, '#0000ff');
  await page.evaluate(() => MB.setBasemap('esriSat'));
  await page.waitForTimeout(300);
  await giveBack(page);
  await settled(page);

  expect(isTile(await pixel(page, { x: 340, y: 240 })), 'not where it was moved from').toBe(true);
  expect(await pixel(page, { x: 340, y: 390 }), 'but where to').toEqual(RED);
  expect(isTile(await pixel(page, { x: 490, y: 240 })), 'the removed one is gone').toBe(true);
  expect(await pixel(page, { x: 640, y: 240 }), 'the new one is there').toEqual(BLUE);
  expect(await wrongTiles(page), 'one base map').toBe(1);
});

test('a grid with its labels, a measurement and an ink stroke made while the context is lost are drawn afterwards', async ({ page }) => {
  await start(page, { tiles: true });
  await settled(page);
  const labels = () => page.evaluate(() => MB.test.symbolsRendered('mb-mgrs'));
  expect(await labels()).toBe(0);
  await lose(page);
  await page.evaluate(() => MB.grids.setSystem('mgrs'));
  await page.waitForTimeout(400);            // (the labels are made into pictures, and those handed to the map)
  const line = await addFeature(page, { type: 'measure-line', points: [{ x: 300, y: 300 }, { x: 500, y: 300 }], style: { color: '#0000ff', weight: 12, opacity: 1 } });
  await tool(page, 'annotate');
  await drag(page, { x: 300, y: 450 }, { x: 500, y: 450 }, { modifiers: ['Shift'] });
  await tool(page, 'select');
  const ink = (await features(page)).find(f => f.id !== line);
  expect(ink, 'the stroke is in the project').toBeTruthy();
  await giveBack(page);
  await settled(page);
  await expect.poll(labels).toBeGreaterThan(0);
  expect(await pixel(page, { x: 350, y: 300 })).toEqual(BLUE);
  expect(isTile(await pixel(page, { x: 400, y: 450 })), 'the stroke is on the map').toBe(false);
  expect(isTile(await pixel(page, { x: 400, y: 480 })), 'on the base map').toBe(true);
});

test('another project opened while the context is lost is the one on the map, also after a second loss', async ({ page }) => {
  await start(page, { tiles: true });
  await shape(page, 300, 200, '#ff0000');
  await settled(page);
  await lose(page);
  await page.evaluate(() => { MB.newProject(); MB.test.setView(40, -100, 14); });
  await shape(page, 450, 200, '#0000ff');
  // given back, and taken again before the engine has read its style
  await page.evaluate(() => MB.test.loseEngineContextAgain());
  await giveBack(page);
  await settled(page);
  expect(isTile(await pixel(page, { x: 340, y: 240 }))).toBe(true);
  expect(await pixel(page, { x: 490, y: 240 })).toEqual(BLUE);
  expect(await wrongTiles(page)).toBe(1);
});

test('lost while a vertex is dragged, the shape is drawn where the vertex was let go', async ({ page }) => {
  await start(page, { tiles: true });
  const id = await addFeature(page, { type: 'polygon', points: box(300, 200, 120), style: FILLED('#0000ff') });
  await tool(page, 'select');
  const mid = await at(page, { x: 360, y: 260 });
  await page.mouse.click(mid.x, mid.y);
  await settled(page);
  const from = await at(page, { x: 420, y: 320 }), to = await at(page, { x: 560, y: 440 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await lose(page);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'edit'));
  await giveBack(page);
  await settled(page);
  const corner = await page.evaluate(i => { const p = MB.test.ring(i)[2]; return MB.test.toPoint(p.lat, p.lng); }, id);
  expect(near(corner, { x: 560, y: 440 }, 3)).toBe(true);
  expect(await pixel(page, { x: 500, y: 385 }), 'filled out to there').toEqual(BLUE);
  expect((await features(page)).length).toBe(1);
});

test('lost while the map is dragged, the map is not stuck afterwards', async ({ page }) => {
  await start(page, { tiles: true });
  await shape(page, 300, 200, '#ff0000');
  await settled(page);
  const from = await at(page, { x: 600, y: 420 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y, { steps: 4 });
  await lose(page);
  await page.mouse.move(from.x + 100, from.y, { steps: 4 });
  await page.mouse.up();
  await giveBack(page);
  await settled(page);
  const was = await view(page);
  await drag(page, { x: 600, y: 420 }, { x: 500, y: 420 });
  await settled(page);
  expect((await view(page)).lng, 'and it is dragged as ever').toBeGreaterThan(was.lng);
});

test('lost while a picture is exported, the picture has the map in it', async ({ page }) => {
  await start(page, { tiles: true });
  await shape(page, 300, 200, '#ff0000');
  await settled(page);
  // nothing reaches the disk: the file is caught at its last click
  await page.evaluate(() => {
    const made = URL.createObjectURL.bind(URL), anchor = HTMLAnchorElement.prototype, clicked = anchor.click;
    URL.createObjectURL = blob => { window.lastBlob = blob; return made(blob); };
    anchor.click = function () { if (!this.hasAttribute('download')) return clicked.apply(this, arguments); window.saved = window.lastBlob; return undefined; };
  });
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="export"]').click();
  await page.locator('#exportDialog [data-k="format"][data-v="png"]').click();
  await page.locator('#exportDialog [data-k="scale"][data-v="1"]').click();
  await page.evaluate(() => MB.test.loseEngineContextInFrame(500));
  await page.locator('#exportDialog [data-act="export"]').click();
  await page.waitForFunction(() => window.saved, null, { timeout: 30000 });
  const [red, tile] = await page.evaluate(async () => {
    const bitmap = await createImageBitmap(window.saved), c = document.createElement('canvas');
    c.width = bitmap.width; c.height = bitmap.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return [[340, 240], [340, 400]].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3));
  });
  expect(await page.evaluate(() => MB.test.framesAsked), 'the first one was lost').toBeGreaterThan(1);
  expect(red).toEqual(RED);
  expect(isTile(tile), 'and the base map: ' + tile).toBe(true);
  expect(await page.evaluate(() => MB.test.densityForced())).toBe(false);
});
