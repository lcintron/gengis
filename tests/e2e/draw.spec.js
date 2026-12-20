// Drawing in a real browser: every tool puts the object the user asked for where they clicked, in the next palette
// color, as one undo step - markers, lines (closed ones become polygons), polygons, the rectangle's three modes,
// circles with a typed radius, preset shapes, icon markers and images - with snapping, the tool keys and the tool
// hint. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, dblclick, drag, tool, features, selected, steps, near } = require('./support/app');

guard(test);

const current = page => page.evaluate(() => MB.tools.current);
const center = (page, id) => page.evaluate(i => MB.test.center(i), id);
const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const count = async (page, n) => { await page.waitForFunction(k => MB.serializeProject().features.length === k, n); };

test('the Marker tool places a marker where the map was clicked, each in its own palette color', async ({ page }) => {
  await start(page);
  const before = await steps(page);
  await tool(page, 'marker');
  await click(page, { x: 320, y: 240 });
  await count(page, 1);

  const one = (await features(page))[0];
  expect(one.type).toBe('marker');
  expect(near(await center(page, one.id), { x: 320, y: 240 }, 2), 'placed where the click was').toBe(true);
  expect(await steps(page), 'one undo step').toBe(before + 1);

  await click(page, { x: 460, y: 320 }); // the tool stays armed ("Continue drawing")
  await count(page, 2);
  const two = await features(page);
  expect(two[1].style.color, 'the next object gets the next color of the palette').not.toBe(two[0].style.color);
});

test('the Line tool: clicks add points, a double-click finishes, Escape gives the line up', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  const pts = [{ x: 300, y: 250 }, { x: 400, y: 250 }, { x: 460, y: 330 }];
  for (const p of pts) await click(page, p);
  await dblclick(page, { x: 520, y: 400 });
  await count(page, 1);

  const line = (await features(page))[0];
  expect(line.type).toBe('line');
  const vs = await vertices(page, line.id);
  expect(vs.length, 'the clicked points, and the one the double-click finished on').toBeGreaterThanOrEqual(3);
  expect(vs.length).toBeLessThanOrEqual(4);
  pts.forEach((p, i) => expect(near(vs[i], p, 2), 'vertex ' + i + ' where it was clicked').toBe(true));

  // given up on halfway: nothing is added, and the tool goes back to Select
  await click(page, { x: 300, y: 450 });
  await click(page, { x: 380, y: 470 });
  await page.keyboard.press('Escape');
  expect(await current(page)).toBe('select');
  expect((await features(page)).length, 'the half-drawn line left nothing behind').toBe(1);
});

test('a line closed on its own first point is saved as a polygon, and says so', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  const first = { x: 320, y: 240 };
  await click(page, first);
  await click(page, { x: 460, y: 240 });
  await click(page, { x: 460, y: 360 });
  await click(page, first); // back on the first point: the outline closes
  await count(page, 1);

  const f = (await features(page))[0];
  expect(f.type).toBe('polygon');
  expect((await vertices(page, f.id)).length).toBe(3);
  await expect(page.locator('#mb-toast.show')).toContainText('saved as a polygon');
});

test('the Polygon tool: clicks add vertices and a double-click closes the shape', async ({ page }) => {
  await start(page);
  await tool(page, 'polygon');
  await click(page, { x: 300, y: 240 });
  await click(page, { x: 440, y: 260 });
  await dblclick(page, { x: 380, y: 380 });
  await count(page, 1);

  const f = (await features(page))[0];
  expect(f.type).toBe('polygon');
  expect((await vertices(page, f.id)).length).toBeGreaterThanOrEqual(3);
});

test('the rectangle draws in each of its three modes, and a turned one keeps its corners', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.rectDraw.setMode('corner'));
  await tool(page, 'rectangle');
  await click(page, { x: 300, y: 230 });
  await click(page, { x: 420, y: 330 });
  await count(page, 1);
  let f = (await features(page))[0];
  expect(f.type).toBe('rectangle');
  expect(await page.evaluate(i => !MB.rectRing(MB.featureLayers[i].getLatLngs()[0]), f.id), 'the diagonal mode draws an upright rectangle').toBe(true);

  // the center mode: the first click is the middle, the second a corner
  await page.evaluate(() => MB.rectDraw.setMode('center'));
  await click(page, { x: 560, y: 280 });
  await click(page, { x: 620, y: 330 });
  await count(page, 2);
  f = (await features(page))[1];
  const mid = await center(page, f.id);
  expect(near(mid, { x: 560, y: 280 }, 2), 'drawn around the first click').toBe(true);

  // three points: one side, then the depth - a rectangle at an angle
  await page.evaluate(() => MB.rectDraw.setMode('three'));
  await click(page, { x: 300, y: 400 });
  await click(page, { x: 420, y: 450 });
  await click(page, { x: 380, y: 520 });
  await count(page, 3);
  f = (await features(page))[2];
  expect(f.type).toBe('rectangle');
  const turned = await page.evaluate(i => !!MB.rectRing(MB.featureLayers[i].getLatLngs()[0]), f.id);
  expect(turned, 'a three-point rectangle is not axis-aligned').toBe(true);

  // and it is still that rectangle after a save and an open (never straightened into its bounding box)
  const before = (await features(page)).map(x => x.latlngs);
  await page.evaluate(() => MB.loadProject(MB.serializeProject()));
  await count(page, 3);
  expect((await features(page)).map(x => x.latlngs)).toEqual(before);
});

test('the Circle tool: two clicks give the radius dragged out, a typed radius places it with one', async ({ page }) => {
  await start(page);
  await tool(page, 'circle');
  await click(page, { x: 350, y: 300 });
  await click(page, { x: 450, y: 300 });
  await count(page, 1);
  let f = (await features(page))[0];
  expect(f.type).toBe('circle');
  const edge = await page.evaluate(i => ({ c: MB.test.center(i), e: MB.test.hitPoint(i) }), f.id);
  expect(Math.abs(edge.e.x - edge.c.x - 100), 'as wide as the radius that was dragged out').toBeLessThanOrEqual(2);

  // a radius typed into the box on the map: one click places a circle of exactly that size
  await page.locator('#radiusInput').fill('500');
  await click(page, { x: 560, y: 300 });
  await count(page, 2);
  expect((await features(page))[1].radius).toBe(500);

  // the unit beside it counts
  await page.locator('#radiusUnit').selectOption('km');
  await page.locator('#radiusInput').fill('1');
  await click(page, { x: 560, y: 480 });
  await count(page, 3);
  expect((await features(page))[2].radius).toBe(1000);

  // nothing typed: the center, the pointer dragged out, then Enter finishes it
  await page.locator('.radius-clear').click();
  await click(page, { x: 320, y: 480 });
  const box = await page.locator('#map').boundingBox();
  await page.mouse.move(box.x + 400, box.y + 480);
  await page.locator('#radiusInput').click();
  await page.keyboard.press('Enter');
  await count(page, 4);
  const last = (await features(page))[3];
  expect(last.type).toBe('circle');
  expect(last.radius, 'about the 80 px the pointer was dragged out').toBeGreaterThan(0);
});

test('a preset shape is dragged out as a box, or placed at its default size by a click', async ({ page }) => {
  await start(page);
  await page.locator('#shapeBtn').click(); // the palette beside the toolbar
  await page.locator('#shapePalette [data-shape="hexagon"]').click();
  expect(await current(page)).toBe('shape');

  await drag(page, { x: 300, y: 220 }, { x: 420, y: 340 });
  await count(page, 1);
  const f = (await features(page))[0];
  expect(f.type).toBe('polygon');
  expect(f.name).toBe('Hexagon');
  expect((await vertices(page, f.id)).length, 'a hexagon has six corners').toBe(6);

  // a click alone: the default size (120 px across)
  await click(page, { x: 560, y: 300 });
  await count(page, 2);
  const vs = await vertices(page, (await features(page))[1].id);
  const w = Math.max(...vs.map(v => v.x)) - Math.min(...vs.map(v => v.x));
  expect(Math.abs(w - 120)).toBeLessThanOrEqual(2);

  // a double-click is one shape, not two (the second click of it is the one that is dropped)
  await dblclick(page, { x: 620, y: 470 });
  await count(page, 3);
  expect((await features(page)).length).toBe(3);
});

test('an icon chosen in the picker is placed as a marker by the next click', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.iconPlace.arm({ name: 'plane' }));
  await tool(page, 'icon');
  await click(page, { x: 360, y: 280 });
  await count(page, 1);

  const f = (await features(page))[0];
  expect(f.type).toBe('marker');
  expect(f.style.markerShape).toBe('icon');
  expect(f.style.markerIcon).toBe('plane');
  expect(f.name).toBe('plane');
});

test('an image from the library is placed by the next click', async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#44aaff"/></svg>';
    MB.state.svgLibrary = { e2e: { id: 'e2e', name: 'Box.svg', kind: 'vector', aspect: 1, dataUrl: MB.svgDataUrl(svg) } };
  });
  await tool(page, 'svg');
  await click(page, { x: 380, y: 300 });
  await count(page, 1);

  const f = (await features(page))[0];
  expect(f.type).toBe('svg');
  expect(f.svg.mode).toBe('pin');
  expect(near(await center(page, f.id), { x: 380, y: 300 }, 2)).toBe(true);
});

test('with "Continue drawing" off the tool hands back to Select with the new object selected', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { MB.state.continueDrawing = false; });
  await tool(page, 'marker');
  await click(page, { x: 340, y: 260 });
  await count(page, 1);

  expect(await current(page)).toBe('select');
  const f = (await features(page))[0];
  expect(await selected(page)).toMatchObject({ id: f.id, type: 'marker' });
});

test('a point drawn near the end of another line snaps onto it, and does not when snapping is off', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const first = (await features(page))[0];
  const end = first.latlngs[first.latlngs.length - 1];

  // a second line whose second point lands 8 px from the first line's end: it takes that point exactly
  await click(page, { x: 300, y: 360 });
  const boxEl = await page.locator('#map').boundingBox();
  await page.mouse.move(boxEl.x + 408, boxEl.y + 254);
  await expect(page.locator('.mb-snap-tip'), 'the snap indicator says what it caught').toBeVisible();
  await click(page, { x: 408, y: 254 });
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);
  expect((await features(page))[1].latlngs[1], 'the vertex is the first line\'s end, exactly').toEqual(end);

  // with snapping off the same point stays where it was put
  await page.evaluate(() => { MB.state.snapping = false; });
  await tool(page, 'select');
  await tool(page, 'line');
  await click(page, { x: 300, y: 470 });
  await page.mouse.move(boxEl.x + 408, boxEl.y + 254);
  await expect(page.locator('.mb-snap-tip')).toHaveCount(0);
  await click(page, { x: 408, y: 254 });
  await dblclick(page, { x: 320, y: 520 });
  await count(page, 3);
  expect((await features(page))[2].latlngs[1]).not.toEqual(end);
});

test('every tool has its key, and the same key again puts the tool away', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { // the image tool needs something to place
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#44aaff"/></svg>';
    MB.state.svgLibrary = { e2e: { id: 'e2e', name: 'Box.svg', kind: 'vector', aspect: 1, dataUrl: MB.svgDataUrl(svg) } };
  });
  const keys = { g: 'move', k: 'scale', m: 'marker', t: 'text', l: 'line', c: 'circle', s: 'svg', n: 'annotate', d: 'measure-distance', a: 'measure-area' };
  for (const [key, name] of Object.entries(keys)) {
    await page.keyboard.press(key);
    expect(await current(page), key + ' chooses ' + name).toBe(name);
    await page.keyboard.press(key);
    expect(await current(page), key + ' again goes back to Select').toBe('select');
  }
  await page.keyboard.press('v');
  expect(await current(page)).toBe('select');

  // P is the plain polygon, whatever preset the button holds
  await page.keyboard.press('p');
  expect(await current(page)).toBe('polygon');
  await page.keyboard.press('p');
  expect(await current(page)).toBe('select');

  // R is the rectangle; pressed again it moves to the next mode and stays on the tool
  await page.keyboard.press('r');
  expect(await current(page)).toBe('rectangle');
  const mode = await page.evaluate(() => MB.rectDraw.mode);
  await page.keyboard.press('r');
  expect(await current(page)).toBe('rectangle');
  expect(await page.evaluate(() => MB.rectDraw.mode)).not.toBe(mode);
  await page.keyboard.press('Escape');

  // I opens the icon picker, F presents; Escape closes each
  await page.keyboard.press('i');
  await expect(page.locator('#iconDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#iconDialog')).toBeHidden();
  await page.keyboard.press('f');
  await expect(page.locator('body')).toHaveClass(/presenting/);
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/presenting/);
});

test('the tool hint above the map says how to use the tool in hand', async ({ page }) => {
  await start(page);
  await expect(page.locator('#toolHint'), 'nothing to say for Select').toHaveClass(/hidden/);
  await tool(page, 'marker');
  await expect(page.locator('#toolHint')).toContainText('place a marker');
  await tool(page, 'line');
  await expect(page.locator('#toolHint')).toContainText('Click to add points');
  await tool(page, 'circle');
  await expect(page.locator('#toolHint')).toContainText('click to set the radius');
  await tool(page, 'select');
  await expect(page.locator('#toolHint')).toHaveClass(/hidden/);
});

test('a double-click finishes a measurement instead of zooming, and zooms again with Select', async ({ page }) => {
  await start(page);
  await tool(page, 'measure-distance');
  await click(page, { x: 300, y: 250 });
  await click(page, { x: 400, y: 300 });
  await dblclick(page, { x: 500, y: 250 });
  await count(page, 1);
  expect((await features(page))[0].type).toBe('measure-line');
  expect(await page.evaluate(() => MB.map.getZoom()), 'the double-click that finished it did not zoom').toBe(14);

  await tool(page, 'select');
  await dblclick(page, { x: 400, y: 300 });
  await page.waitForFunction(() => MB.map.getZoom() === 15);
});
