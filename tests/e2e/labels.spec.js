// Labels and measuring in a real browser: the name an object shows on the map (where it sits, its size, color and
// background, and growing with the map), the tip that appears when the pointer rests on an object, the measurement
// labels per object and by the global setting, what the distance and area tools write on the map, and how a text
// object is drawn from its style. (Run with: npm run e2e)
//
// Labels and tips are found by the app's own classes on the elements the map positions (.mb-name-label,
// .mb-measure-label, .mb-measure-result, .mb-seg-label, .mb-name-tip) and a text by its box, and how big each is
// drawn is read off those elements. That holds only while the engine keeps them as elements of the page; should one
// of them become part of the engine's own drawing, these checks need a hook in js/testhooks.js instead.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, dblclick, drag, tool, selected, addFeature } = require('./support/app');

guard(test);

const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const nameLabel = page => page.locator('#map .mb-name-label');
const measureLabel = page => page.locator('#map .mb-measure-label');
const textBox = (page, id) => page.locator(`#map textarea[data-mb-text="${id}"]`);

// Where an element sits, in pixels relative to #map (what the eye sees: any transform included).
async function boxOf(page, locator) {
  const m = await page.locator('#map').boundingBox(), b = await locator.boundingBox();
  return { x0: b.x - m.x, y0: b.y - m.y, x1: b.x - m.x + b.width, y1: b.y - m.y + b.height, w: b.width, h: b.height };
}
const styleOf = (locator, prop) => locator.evaluate((el, p) => getComputedStyle(el)[p], prop);

async function pick(page, id) {
  await click(page, await hit(page, id));
  await expect.poll(() => selected(page)).toMatchObject({ id });
}
// A named object with its name label on, set from Properties as a user would.
async function nameAndShow(page, id, name) {
  await pick(page, id);
  await page.locator('#propName').fill(name);
  await page.locator('#propName').blur();
  await page.locator('#propsBody [data-lk="show"]').check();
  await expect(nameLabel(page)).toHaveCount(1);
}
const zoomTo = async (page, z) => {
  await page.evaluate(n => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, n); }, z);
  await page.waitForFunction(n => MB.test.view().zoom === n, z);
};

test('an object shows its name on the map where, and as, Properties says', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 320 } });
  await tool(page, 'select');
  // a name with markup in it: what the map shows is the name itself, never the markup
  await nameAndShow(page, marker, 'Pad <b>39A</b>');
  await expect(nameLabel(page), 'the name as typed, markup and all').toHaveText('Pad <b>39A</b>');

  // its color and size (neither is the default white at 12 px)
  await page.locator('#propsBody [data-lk="color"]').fill('#ff6600');
  await expect.poll(() => styleOf(nameLabel(page), 'color')).toBe('rgb(255, 102, 0)');
  await page.locator('#propsBody [data-lk="size"]').fill('24');
  await expect.poll(() => styleOf(nameLabel(page), 'fontSize')).toBe('24px');

  // above the marker by default; moved to its right, the label starts right of the marker's point
  const above = await boxOf(page, nameLabel(page));
  expect(above.y1, 'the label stands above the point it names').toBeLessThan(320);
  await page.locator('#propsBody [data-ls="h"] button[data-v="right"]').click();
  await expect.poll(async () => (await boxOf(page, nameLabel(page))).x0 > 400, { message: 'right of the point' }).toBe(true);

  // and its background can be taken away
  expect(await styleOf(nameLabel(page), 'backgroundColor'), 'a label has a backing by default').not.toBe('rgba(0, 0, 0, 0)');
  await page.locator('#propsBody [data-lk="bg"]').uncheck();
  await expect.poll(() => styleOf(nameLabel(page), 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
});

test('a name label set to scale with the map grows with it; one fixed in pixels does not', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 320 } });
  await tool(page, 'select');
  await nameAndShow(page, marker, 'Camp');

  // fixed pixels (the default): a zoom level in leaves it the size it was
  const fixed = await boxOf(page, nameLabel(page));
  await zoomTo(page, 15);
  const stillFixed = await boxOf(page, nameLabel(page));
  expect(Math.abs(stillFixed.h - fixed.h), 'the same size at every zoom').toBeLessThan(1);

  // scaled with the map: a level in is twice the size, and a level out is back
  await page.locator('#propsBody [data-ls="scale"] button[data-v="map"]').click();
  const at15 = await boxOf(page, nameLabel(page));
  await zoomTo(page, 16);
  const at16 = await boxOf(page, nameLabel(page));
  expect(at16.h / at15.h, 'twice as tall one zoom level in').toBeGreaterThan(1.8);
  expect(at16.h / at15.h).toBeLessThan(2.2);
  await zoomTo(page, 15);
  expect(Math.abs((await boxOf(page, nameLabel(page))).h - at15.h), 'and back').toBeLessThan(1);
});

test('the name of an object appears as a tip once the pointer has rested on it', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 320 } });
  await tool(page, 'select');
  await pick(page, marker);
  await page.locator('#propName').fill('Water point');
  await page.locator('#propName').blur();
  await page.keyboard.press('Escape'); // nothing selected: the pointer is free to rest on it
  const tip = page.locator('#map .mb-name-tip');

  const p = await at(page, await hit(page, marker));
  await page.mouse.move(p.x + 180, p.y + 120); // clear of it first: the tip waits for the pointer to arrive and rest
  await page.mouse.move(p.x, p.y);
  await expect(tip, 'nothing the moment the pointer arrives').toHaveCount(0);
  await expect(tip, 'and the name once it has rested there').toHaveText('Water point');

  // the pointer moved away: the tip goes with it
  await page.mouse.move(p.x + 180, p.y + 120);
  await expect(tip).toHaveCount(0);
});

test('an object shows the measurements that are ticked for it, and they follow an edit', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: [{ x: 300, y: 250 }, { x: 460, y: 250 }, { x: 460, y: 380 }, { x: 300, y: 380 }] });
  await tool(page, 'select');
  await pick(page, poly);

  await expect(measureLabel(page), 'nothing is labeled until it is asked for').toHaveCount(0);
  await page.locator('#propMeasure input[data-show="area"]').check();
  await expect(measureLabel(page)).toHaveCount(1);
  await expect(measureLabel(page), 'the measurement it was asked for, named').toContainText('Area');
  const area = await measureLabel(page).textContent();
  expect(area, 'with a value in it').toMatch(/\d/);

  // a vertex dragged out: the label says the new area
  const vs = await vertices(page, poly);
  await drag(page, vs[1], { x: 620, y: 250 });
  await expect.poll(() => measureLabel(page).textContent(), { message: 'the label follows the shape' }).not.toBe(area);

  // unticked it goes; the global setting puts the summary back on every shape
  await page.locator('#propMeasure input[data-show="area"]').uncheck();
  await expect(measureLabel(page)).toHaveCount(0);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setMeasure').check();
  await expect(measureLabel(page)).toHaveCount(1);
  await expect(measureLabel(page), 'the global summary this time: the measurement alone, under no heading').toHaveText(/^[\d.,]+ km²$/);
});

test('the distance tool labels the total and every segment; the area tool labels the area', async ({ page }) => {
  await start(page);
  await tool(page, 'measure-distance');
  await click(page, { x: 300, y: 260 });
  await click(page, { x: 420, y: 300 });
  await dblclick(page, { x: 540, y: 260 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);

  const result = page.locator('#map .mb-measure-result');
  await expect(result, 'the total of the measurement').toHaveCount(1);
  await expect(result).toContainText(/\d/);
  await expect(page.locator('#map .mb-seg-label'), 'one label per segment').toHaveCount(2);

  await tool(page, 'measure-area');
  await click(page, { x: 300, y: 380 });
  await click(page, { x: 460, y: 380 });
  await dblclick(page, { x: 460, y: 480 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  await expect(result, 'and the area measurement has one of its own').toHaveCount(2);
  await expect(result.last(), 'reading as an area').toContainText('²');
});

test('a click on a name label picks the object it names', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 320 } });
  await tool(page, 'select');
  await nameAndShow(page, marker, 'Depot');
  await page.keyboard.press('Escape'); // the first press leaves the tick box in Properties, the second lets the object go
  await page.keyboard.press('Escape');
  expect(await selected(page), 'a label takes a click for its object only while the object is not held').toBe(null);

  const b = await boxOf(page, nameLabel(page));
  await click(page, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
  expect(await selected(page), 'the name is the object: a click on it picks the object').toMatchObject({ id: marker });
});

test('changing the units rewrites every label on the map', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: [{ x: 300, y: 250 }, { x: 460, y: 250 }, { x: 460, y: 380 }, { x: 300, y: 380 }] });
  await tool(page, 'select');
  await pick(page, poly);
  await page.locator('#propMeasure input[data-show="perimeter"]').check();
  await expect(measureLabel(page)).toHaveCount(1);
  const metric = await measureLabel(page).textContent();
  expect(metric, 'metric to begin with').toMatch(/\d\s*(m|km)\b/);

  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#unitsSeg2 button[data-units="imperial"]').click();
  await expect.poll(() => measureLabel(page).textContent(), { message: 'the same measurement in feet or miles' }).toMatch(/\d\s*(ft|mi)\b/);
  expect(await measureLabel(page).textContent()).not.toBe(metric);
});

test('a text is drawn in the font, size, color, weight, alignment, backing and shadow it is given', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', at: { x: 400, y: 300 }, text: 'Hello' });
  const box = textBox(page, id);
  await expect(box).toHaveValue('Hello');
  expect(await styleOf(box, 'fontSize'), 'the default size to begin with').toBe('14px');

  await tool(page, 'select');
  await pick(page, id);
  const props = page.locator('#propsBody');
  await props.locator('[data-k="textFont"]').selectOption('courier');
  await props.locator('[data-k="textSize"]').fill('28');
  await props.locator('[data-k="textColor"]').fill('#ff6600');
  await props.locator('[data-toggle="textBold"]').click();
  await props.locator('[data-toggle="textItalic"]').click();
  await props.locator('[data-toggle="textUnderline"]').click();
  await props.locator('[data-set="textAlign"] button[data-v="right"]').click();
  await props.locator('[data-k="textBg"]').fill('#003366');
  await props.locator('[data-k="textBgOpacity"]').fill('0.5');
  await props.locator('[data-k="textShadowColor"]').fill('#ff0000');
  await props.locator('[data-k="textShadowOffset"]').fill('2');
  await props.locator('[data-k="textShadowBlur"]').fill('4');

  await expect.poll(() => styleOf(box, 'fontSize')).toBe('28px');
  expect(await styleOf(box, 'fontFamily')).toContain('Courier New');
  expect(await styleOf(box, 'color')).toBe('rgb(255, 102, 0)');
  expect(await styleOf(box, 'fontWeight')).toBe('700');
  expect(await styleOf(box, 'fontStyle')).toBe('italic');
  expect(await styleOf(box, 'textDecorationLine')).toContain('underline');
  expect(await styleOf(box, 'textAlign')).toBe('right');
  expect(await styleOf(box, 'backgroundColor'), 'the backing, at the opacity set for it').toBe('rgba(0, 51, 102, 0.5)');
  expect(await styleOf(box, 'textShadow'), 'and the shadow, as far and as soft as it was set').toBe('rgba(255, 0, 0, 0.6) 2px 2px 4px');

  // and both can be taken away
  await props.locator('[data-k="textBgOn"]').uncheck();
  await props.locator('[data-k="textShadowOn"]').uncheck();
  await expect.poll(() => styleOf(box, 'backgroundColor'), { message: 'no backing' }).toBe('rgba(0, 0, 0, 0)');
  expect(await styleOf(box, 'textShadow'), 'and no shadow').toBe('none');

  // the anchor: which side of the box sits on the text's map point
  // the anchor moves the box by half its size, so the tolerance here is far smaller than the move it must see
  const point = (await vertices(page, id))[0];
  const middle = await boxOf(page, box);
  expect(middle.w, 'the box is wide enough for the anchor to be told from the middle').toBeGreaterThan(40);
  expect(Math.abs((middle.x0 + middle.x1) / 2 - point.x), 'centered on its point to begin with').toBeLessThan(8);
  expect(Math.abs((middle.y0 + middle.y1) / 2 - point.y)).toBeLessThan(8);
  await props.locator('[data-set="textHAnchor"] button[data-v="left"]').click();
  await props.locator('[data-set="textVAnchor"] button[data-v="top"]').click();
  await expect.poll(async () => {
    const b = await boxOf(page, box);
    return Math.abs(b.x0 - point.x) < 8 && Math.abs(b.y0 - point.y) < 8;
  }, { message: 'anchored at its top left corner, the box hangs from the point' }).toBe(true);
});

test('a text sized in pixels stays as it is on screen; one sized on the map grows with it', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', at: { x: 400, y: 300 }, text: 'Marker post' });
  const box = textBox(page, id);
  await expect(box).toHaveValue('Marker post');

  const fixed = await boxOf(page, box);
  await zoomTo(page, 15);
  expect(Math.abs((await boxOf(page, box)).h - fixed.h), 'fixed pixels: the same size at every zoom').toBeLessThan(1);

  await tool(page, 'select');
  await pick(page, id);
  await page.locator('#propsBody [data-set="textScale"] button[data-v="map"]').click();
  const at15 = await boxOf(page, box);
  await zoomTo(page, 16);
  const at16 = await boxOf(page, box);
  expect(at16.h / at15.h, 'scaling with the map: twice as tall one level in').toBeGreaterThan(1.8);
  expect(at16.h / at15.h).toBeLessThan(2.2);
});
