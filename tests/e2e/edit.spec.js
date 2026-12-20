// Editing objects in a real browser: picking them, dragging vertices and whole objects, the scale box and the rotate
// knob, the Properties fields, delete, duplicate, undo and redo, locks, grouped layers, styles, and the geometry
// operations (convert, join). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, rightClick, drag, tool, features, selected, steps, addFeature, near } = require('./support/app');

guard(test);

const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const center = (page, id) => page.evaluate(i => MB.test.center(i), id);
const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const multi = page => page.evaluate(() => MB.multi.size);
const lastStep = page => page.evaluate(() => (MB.history.undo[MB.history.undo.length - 1] || {}).label);

// Pick an object on the map (and, with Shift, add it to the selection).
async function pick(page, id, shift) {
  const p = await hit(page, id);
  if (shift) await page.keyboard.down('Shift');
  await click(page, p);
  if (shift) await page.keyboard.up('Shift');
}

// Drag one of the app's own handles (the scale box, the rotate knob, a ground image's move handle) by dx, dy.
async function dragHandle(page, selector, dx, dy, opts) {
  opts = opts || {};
  const b = await page.locator(selector).boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  for (const m of opts.modifiers || []) await page.keyboard.down(m);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  if (opts.escape) await page.keyboard.press('Escape'); // given up halfway: everything goes back as it was
  await page.mouse.up();
  for (const m of opts.modifiers || []) await page.keyboard.up(m);
}

const LINE = [{ x: 300, y: 250 }, { x: 420, y: 250 }, { x: 480, y: 330 }];
const BOX = [{ x: 300, y: 250 }, { x: 440, y: 250 }, { x: 440, y: 360 }, { x: 300, y: 360 }];

test('a click picks an object, Shift adds another, and an empty click or Escape lets them go', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  const marker = await addFeature(page, { type: 'marker', at: { x: 560, y: 400 } });
  await tool(page, 'select');

  await pick(page, line);
  expect(await selected(page)).toMatchObject({ id: line, type: 'line' });

  await pick(page, marker, true);
  expect(await multi(page), 'both are held').toBe(2);

  await click(page, { x: 700, y: 480 }); // nothing there
  expect(await selected(page)).toBe(null);
  expect(await multi(page)).toBe(0);

  await pick(page, marker);
  expect(await selected(page)).not.toBe(null);
  await page.keyboard.press('Escape');
  expect(await selected(page)).toBe(null);
});

test('a vertex is dragged to a new place, as one saved step', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  await tool(page, 'select');
  await pick(page, line);

  const before = await vertices(page, line), was = await steps(page);
  await drag(page, before[1], { x: before[1].x + 60, y: before[1].y + 20 });
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'edit'));

  const after = await vertices(page, line);
  expect(near(after[1], { x: before[1].x + 60, y: before[1].y + 20 }, 3), 'the vertex followed the pointer').toBe(true);
  expect(near(after[0], before[0], 1), 'the others stayed').toBe(true);
  expect(await steps(page), 'one step, labeled as an edit').toBe(was + 1);
  expect(await lastStep(page)).toBe('edit');
});

test('a midpoint dragged adds a vertex, and a right-click on one takes it away', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  await tool(page, 'select');
  await pick(page, line);

  const mid = await hit(page, line); // the middle of the first edge: the handle between two vertices
  await drag(page, mid, { x: mid.x, y: mid.y - 60 });
  await page.waitForFunction(i => MB.test.vertices(i).length === 4, line);

  const vs = await vertices(page, line);
  await rightClick(page, vs[1]);
  await page.waitForFunction(i => MB.test.vertices(i).length === 3, line);
  expect((await features(page))[0].type).toBe('line');
});

test('a right-click on a marker opens its menu and never takes it off the map', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  await tool(page, 'select');
  await pick(page, marker);

  await rightClick(page, await hit(page, marker));
  await expect(page.locator('.mb-ctx:not(.sub)')).toBeVisible();
  expect((await features(page)).length, 'the marker is still in the project').toBe(1);
  expect(await page.evaluate(i => MB.test.onMap(i), marker), 'and still on the map').toBe(true);
});

test('the Move tool drags a whole object, and a turned rectangle stays a rectangle', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: BOX });
  await tool(page, 'select');
  await pick(page, poly);
  await tool(page, 'move');

  const before = await vertices(page, poly), was = await steps(page);
  await drag(page, await hit(page, poly), { x: 560, y: 430 }, { steps: 16 });
  await page.waitForFunction(n => MB.history.undo.length === n, was + 1); // the drag is saved as one step
  const after = await vertices(page, poly);
  const dx = after[0].x - before[0].x, dy = after[0].y - before[0].y;
  expect(Math.abs(dx), 'it really moved').toBeGreaterThan(40);
  after.forEach((p, i) => expect(near(p, { x: before[i].x + dx, y: before[i].y + dy }, 2), 'vertex ' + i + ' moved with the rest').toBe(true));

  // a rectangle drawn at an angle: dragged across the map it is still a rectangle, still turned
  const turned = await addFeature(page, { type: 'rectangle', points: [{ x: 300, y: 450 }, { x: 400, y: 410 }, { x: 440, y: 490 }, { x: 340, y: 530 }] });
  await pick(page, turned);
  const was2 = await steps(page);
  await drag(page, await hit(page, turned), { x: 620, y: 300 }, { steps: 16 });
  await page.waitForFunction(n => MB.history.undo.length === n, was2 + 1);
  expect(await page.evaluate(i => !!MB.rectRing(MB.featureLayers[i].getLatLngs()[0]), turned), 'four corners, still turned').toBe(true);
  expect(await page.evaluate(i => MB.isRectRing(MB.featureLayers[i].getLatLngs()[0], true), turned), 'and square again after the drag').toBe(true);
});

test('the Scale tool resizes from a handle, and Escape halfway puts the object back exactly', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: BOX });
  await tool(page, 'select');
  await pick(page, poly);
  await tool(page, 'scale');
  await expect(page.locator('.mb-scale-box')).toBeVisible();
  expect(await page.locator('.mb-scale-h').count(), 'eight handles around it').toBe(8);

  const before = await vertices(page, poly);
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 80, 60);
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'scale'));
  const grown = await vertices(page, poly);
  const width = vs => Math.max(...vs.map(v => v.x)) - Math.min(...vs.map(v => v.x));
  expect(width(grown), 'the box grew with the handle').toBeGreaterThan(width(before) + 60);

  // Esc while the handle is held: back exactly as it was
  const kept = (await features(page))[0].latlngs;
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 70, 70, { escape: true });
  expect((await features(page))[0].latlngs, 'put back corner for corner').toEqual(kept);
});

test('the rotate knob turns the selection, and Shift keeps it to whole 15 degree steps', async ({ page }) => {
  await start(page);
  const rect = await addFeature(page, { type: 'rectangle', points: BOX });
  await tool(page, 'select');
  await pick(page, rect);
  await tool(page, 'scale');
  await expect(page.locator('.mb-rot-h')).toBeVisible();

  await dragHandle(page, '.mb-rot-h', 120, 90, { modifiers: ['Shift'] });
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'rotate'));
  const angle = await page.evaluate(i => MB.ringAngle(MB.featureLayers[i].getLatLngs()[0]), rect);
  const off = angle % 15;
  expect(Math.min(off, 15 - off), 'it landed on a whole 15 degree step (angle ' + angle + ')').toBeLessThan(0.6);
});

test('a circle takes the radius typed into Properties', async ({ page }) => {
  await start(page);
  const circle = await addFeature(page, { type: 'circle', at: { x: 400, y: 300 }, radius: 300 });
  await tool(page, 'select');
  await pick(page, circle);

  await page.locator('#propRadius').fill('750');
  await page.locator('#propRadius').blur(); // the field is read when it is left, as the user leaves it
  await page.waitForFunction(() => MB.serializeProject().features[0].radius === 750);
  expect((await features(page))[0].radius).toBe(750);
});

test('Delete removes the selection, Ctrl+D copies it, and the Undo and Redo buttons walk the steps', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  await tool(page, 'select');

  await pick(page, marker);
  await page.locator('#map').press('Delete');
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);

  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  await page.locator('#redoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);

  // a copy of what is selected
  await pick(page, marker);
  await page.keyboard.press('Control+d');
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  const sel = await selected(page);
  expect(sel.id).not.toBe(marker);
  expect(sel.type).toBe('marker');
});

test('a locked object is selected but neither moved nor deleted', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  await page.evaluate(i => MB.setFeatureLocked(i, true), line);
  await tool(page, 'select');

  await pick(page, line);
  expect(await selected(page), 'a locked object still shows its properties').toMatchObject({ id: line });

  await page.locator('#map').press('Delete');
  await expect(page.locator('#mb-toast.show')).toContainText('locked');
  expect((await features(page)).length).toBe(1);

  // the Move tool drags the map under it instead, so what the object is made of is what says it did not move
  const before = (await features(page))[0].latlngs;
  await tool(page, 'move');
  await drag(page, await hit(page, line), { x: 600, y: 430 });
  expect((await features(page))[0].latlngs, 'the drag moved nothing').toEqual(before);
});

test('a grouped layer is picked and moved as one object', async ({ page }) => {
  await start(page);
  const a = await addFeature(page, { type: 'line', points: LINE });
  const b = await addFeature(page, { type: 'polygon', points: [{ x: 520, y: 250 }, { x: 620, y: 250 }, { x: 620, y: 350 }, { x: 520, y: 350 }] });
  await page.evaluate(() => { MB.setLayerGrouped(MB.activeLayer().id, true); MB.commit('group'); });
  await tool(page, 'select');

  await pick(page, a);
  expect(await multi(page), 'one click holds every object of the layer').toBe(2);

  await tool(page, 'move');
  const before = { a: await vertices(page, a), b: await vertices(page, b) };
  await drag(page, await hit(page, a), { x: 420, y: 430 }, { steps: 16 });
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'move group'));
  const after = { a: await vertices(page, a), b: await vertices(page, b) };
  const dx = after.a[0].x - before.a[0].x, dy = after.a[0].y - before.a[0].y;
  expect(Math.abs(dx) + Math.abs(dy)).toBeGreaterThan(40);
  after.b.forEach((p, i) => expect(near(p, { x: before.b[i].x + dx, y: before.b[i].y + dy }, 2), 'the other object moved with it').toBe(true));
});

test('style changes reach the object: a filled shape takes a click inside it, an unfilled one does not', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: BOX });
  await page.evaluate(i => MB.applyStyle(MB.featureLayers[i], { dash: 'dashed', fillPattern: 'hatch', fill: true, weight: 6 }), poly);
  await page.waitForFunction(() => MB.serializeProject().features[0].style.dash === 'dashed');
  const st = (await features(page))[0].style;
  expect(st).toMatchObject({ dash: 'dashed', fillPattern: 'hatch', fill: true, weight: 6 });

  await tool(page, 'select');
  const inside = await center(page, poly);
  await click(page, inside);
  expect(await selected(page), 'the fill takes the click').toMatchObject({ id: poly });

  await page.evaluate(() => MB.deselect());
  await page.evaluate(i => MB.applyStyle(MB.featureLayers[i], { fill: false }), poly);
  await page.waitForFunction(() => MB.serializeProject().features[0].style.fill === false);
  await click(page, inside);
  expect(await selected(page), 'with no fill the click goes through to the map').toBe(null);
});

test('lines and shapes are converted and joined', async ({ page }) => {
  await start(page);
  // a line closed into a polygon
  const line = await addFeature(page, { type: 'line', points: LINE });
  const poly = await page.evaluate(i => MB.convertFeature(MB.featureLayers[i]).mb.id, line);
  expect((await features(page))[0].type).toBe('polygon');
  expect((await vertices(page, poly)).length).toBe(3);

  // two lines that meet at a point, joined into one
  await page.evaluate(() => { MB.clearAll(); MB.createLayer('Layer 1'); MB.resetHistory(); });
  const a = await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 400, y: 250 }] });
  const b = await addFeature(page, { type: 'line', points: [{ x: 400, y: 250 }, { x: 460, y: 330 }] });
  const joined = await page.evaluate(([x, y]) => MB.joinLines([MB.featureLayers[x], MB.featureLayers[y]]).mb.id, [a, b]);
  expect((await features(page)).length).toBe(1);
  expect((await features(page))[0].type).toBe('line');
  expect((await vertices(page, joined)).length).toBe(3);

  // two overlapping shapes, joined into their outline
  await page.evaluate(() => { MB.clearAll(); MB.createLayer('Layer 1'); MB.resetHistory(); });
  const p1 = await addFeature(page, { type: 'polygon', points: BOX });
  const p2 = await addFeature(page, { type: 'polygon', points: [{ x: 380, y: 300 }, { x: 520, y: 300 }, { x: 520, y: 420 }, { x: 380, y: 420 }] });
  const union = await page.evaluate(([x, y]) => MB.joinShapes([MB.featureLayers[x], MB.featureLayers[y]]).mb.id, [p1, p2]);
  expect((await features(page)).length).toBe(1);
  expect((await features(page))[0].type).toBe('polygon');
  expect((await vertices(page, union)).length, 'the outline of both').toBeGreaterThan(4);
});

test('an image on the ground is moved by its handle', async ({ page }) => {
  await start(page);
  const id = await page.evaluate(() => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#44aaff"/></svg>';
    MB.state.svgLibrary = { e2e: { id: 'e2e', name: 'Box.svg', kind: 'vector', aspect: 1, dataUrl: MB.svgDataUrl(svg) } };
    const ll = MB.test.toLatLng(400, 300);
    const f = MB.createSvgFeature([ll.lat, ll.lng], 'e2e', { mode: 'ground', width: 600 });
    MB.commit('place svg');
    return f.mb.id;
  });
  await tool(page, 'select');
  await pick(page, id);

  const before = await center(page, id);
  await dragHandle(page, '.mb-handle', 90, 60);
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'move'));
  const after = await center(page, id);
  expect(near(after, { x: before.x + 90, y: before.y + 60 }, 3), 'the image followed its handle').toBe(true);
});
