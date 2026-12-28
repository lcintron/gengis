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

test('labels, fill patterns and a picture made meanwhile are there after two and three losses in a row', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(() => MB.grids.setSystem('mgrs'));
  const dotted = x => addFeature(page, { type: 'polygon', points: box(x, 200, 80), style: Object.assign(FILLED('#0000ff'), { fillPattern: 'dots' }) });
  // the colors in one: a pattern is several, and one that is gone shows the bare map
  const across = x => page.evaluate(async from => {
    const seen = new Set();
    for (let i = 5; i < 75; i += 2) seen.add((await MB.test.mapPixel(from + i, 205 + (i * 5) % 67)).join());
    return seen.size;
  }, x);
  const labels = () => page.evaluate(() => MB.test.symbolsRendered('mb-mgrs'));
  await dotted(300);
  await settled(page);
  await expect.poll(labels).toBeGreaterThan(0);
  const had = { labels: await labels(), across: await across(300) };
  expect(had.across).toBeGreaterThan(2);
  for (const times of [2, 3]) {
    await lose(page);
    const x = 300 + 110 * times;
    await dotted(x);
    for (let k = 1; k < times; k++) await page.evaluate(() => MB.test.loseEngineContextAgain());
    await giveBack(page);
    await settled(page);
    await expect.poll(labels, `${times} in a row`).toBe(had.labels);
    expect(await across(300)).toBeGreaterThan(2);
    expect(await across(x), 'the one drawn meanwhile').toBeGreaterThan(2);
  }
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

// The Export dialog with a PNG at that resolution chosen, and the file caught at its last click: nothing reaches the disk.
async function openExport(page, scale) {
  await page.evaluate(() => {
    const made = URL.createObjectURL.bind(URL), anchor = HTMLAnchorElement.prototype, clicked = anchor.click;
    URL.createObjectURL = blob => { window.lastBlob = blob; return made(blob); };
    anchor.click = function () { if (!this.hasAttribute('download')) return clicked.apply(this, arguments); window.saved = window.lastBlob; return undefined; };
  });
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="export"]').click();
  await page.locator('#exportDialog [data-k="format"][data-v="png"]').click();
  await page.locator(`#exportDialog [data-k="scale"][data-v="${scale}"]`).click();
}
// The picture made: its colors at those places of the map, and what the dialog says of it.
async function exported(page, scale, places) {
  await page.locator('#exportDialog [data-act="export"]').click();
  await page.waitForFunction(() => window.saved, null, { timeout: 45000 });
  await expect(page.locator('#exportDialog')).toContainText('Saved:');
  const colors = await page.evaluate(async ([s, at]) => {
    const bitmap = await createImageBitmap(window.saved), c = document.createElement('canvas');
    c.width = bitmap.width; c.height = bitmap.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return at.map(p => Array.from(ctx.getImageData(p.x * s, p.y * s, 1, 1).data).slice(0, 3));
  }, [scale, places]);
  return { colors, said: await page.locator('#exportDialog').innerText() };
}
const GAPS = 'some of the map tiles did not load';

for (const scale of [1, 2]) {
  test(`lost while a picture is exported at ${scale}x, the picture has the map in it`, async ({ page }) => {
    await start(page, { tiles: true });
    await shape(page, 300, 200, '#ff0000');
    await settled(page);
    await openExport(page, scale);
    await page.evaluate(() => MB.test.loseEngineContextInFrame(500));
    const { colors, said } = await exported(page, scale, [{ x: 340, y: 240 }, { x: 340, y: 400 }]);
    expect(await page.evaluate(() => MB.test.framesAsked), 'the first one was lost').toBeGreaterThan(1);
    expect(colors[0]).toEqual(RED);
    expect(isTile(colors[1]), 'and the base map: ' + colors[1]).toBe(true);
    expect(said).not.toContain(GAPS);
    expect(said).not.toContain('did not load');
    expect(await page.evaluate(() => MB.test.densityForced())).toBe(false);
    expect(await wrongTiles(page), 'and only the one base map is left on the map').toBe(1);
  });
}

// The page hears of a loss a moment after it: the export puts the density back in that moment, which resizes the map.
test('lost in the middle of drawing a 2x picture, before the page is told: the picture is sharp and the map whole', async ({ page }) => {
  await start(page, { tiles: true });
  await shape(page, 300, 200, '#ff0000');
  await settled(page);
  await openExport(page, 2);
  await page.evaluate(() => MB.test.loseEngineContextInRender(300));
  const { colors, said } = await exported(page, 2, [{ x: 340, y: 240 }, { x: 340, y: 400 }]);
  expect(await page.evaluate(() => MB.test.framesAsked), 'the first one was lost').toBeGreaterThan(1);
  expect(colors[0]).toEqual(RED);
  expect(isTile(colors[1]), 'and the base map: ' + colors[1]).toBe(true);
  expect(said, 'the sharper tiles were waited for').not.toContain('at screen detail');
  expect(said).not.toContain(GAPS);

  await settled(page);
  expect(await pixel(page, { x: 340, y: 240 }), 'the map on screen').toEqual(RED);
  expect(isTile(await pixel(page, { x: 340, y: 400 }))).toBe(true);
  expect(await wrongTiles(page)).toBe(1);
});

// After a loss every tile is fetched a second time. `how` answers those: late (longer than a frame is waited for), or never.
for (const [what, how] of [['come late are in the picture', 'late'], ['do not come are said to be missing', 'never']]) {
  test('lost while a picture is exported, tiles that ' + what, async ({ page }) => {
    test.setTimeout(70000);
    await start(page, { tiles: true });
    let second = false;
    await page.route(url => !/^https?:\/\/localhost/.test(url.href), async route => {
      if (second && how === 'never') return route.abort();
      if (second) await new Promise(r => setTimeout(r, 12000));
      return route.fallback();
    });
    await shape(page, 300, 200, '#ff0000');
    await settled(page);
    await openExport(page, 1);
    second = true;
    await page.evaluate(() => MB.test.loseEngineContextInFrame(300));
    const { colors, said } = await exported(page, 1, [{ x: 340, y: 240 }, { x: 340, y: 400 }]);
    expect(colors[0]).toEqual(RED);
    expect(isTile(colors[1])).toBe(how === 'late');
    expect(said.includes(GAPS)).toBe(how === 'never');
  });
}
