// Editing objects in a real browser: picking them, dragging vertices and whole objects, the scale box and the rotate
// knob, the Properties fields, delete, duplicate, copy and paste style, undo and redo, locks, grouped layers, and the
// geometry operations (convert, join). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, rightClick, drag, tool, features, selected, steps, addFeature, near, still } = require('./support/app');

guard(test);

const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const center = (page, id) => page.evaluate(i => MB.test.center(i), id);
const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const angle = (page, id) => page.evaluate(i => MB.test.angle(i), id);
// how far the drawing on the map really is turned, from the element the map put there
const shownAngle = (page, id) => page.evaluate(i => MB.test.shownAngle(i), id);
const multi = page => page.evaluate(() => MB.multi.size);
const lastStep = page => page.evaluate(() => (MB.history.undo[MB.history.undo.length - 1] || {}).label);
const box = vs => {
  const xs = vs.map(v => v.x), ys = vs.map(v => v.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
};

// Pick an object on the map (and, with Shift, add it to the selection).
async function pick(page, id, shift) {
  const p = await hit(page, id);
  if (shift) await page.keyboard.down('Shift');
  await click(page, p);
  if (shift) await page.keyboard.up('Shift');
}

// Drag one of the app's own handles (the scale box, the rotate knob, a ground image's move handle) by dx, dy.
// opts.escape gives the drag up halfway; opts.during is checked while the handle is still held.
async function dragHandle(page, selector, dx, dy, opts) {
  opts = opts || {};
  const b = await page.locator(selector).boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  for (const m of opts.modifiers || []) await page.keyboard.down(m);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  if (opts.during) await opts.during();
  if (opts.escape) await page.keyboard.press('Escape'); // given up halfway: everything goes back as it was
  await page.mouse.up();
  for (const m of opts.modifiers || []) await page.keyboard.up(m);
}

// The number box beside a slider in Properties (the slider's own value, typed).
const sliderBox = (page, id) => page.locator(`${id} + .stepper input`);
async function typeInto(page, locator, value) {
  await locator.fill(String(value));
  await locator.press('Enter');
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

test('a vertex let go on a catch leaves the object picked, wherever the pointer ended up', async ({ page }) => {
  // The handle moves to the catch, away from under the pointer, so the browser sends the click that follows the
  // drag to the map instead of to the handle. Read as a click on the map that would drop the selection the user is
  // still working with - or pick up whatever lies where the pointer came to rest.
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 280, y: 250 }, { x: 400, y: 250 }] });
  // A line end of its own for each round, because a catch is taken exactly: a vertex let go on the end it is
  // already on changes nothing, and a change of nothing is no step to wait for.
  const ends = [{ x: 540, y: 210 }, { x: 600, y: 300 }, { x: 520, y: 390 }];
  const others = [];
  for (const e of ends) others.push(await addFeature(page, { type: 'line', points: [e, { x: e.x + 40, y: e.y + 60 }] }));

  // let go 4, 10 and 14 px short of one: the handle catches and jumps those pixels out from under the pointer
  const offs = [4, 10, 14];
  for (let i = 0; i < offs.length; i++) {
    const off = offs[i], target = (await vertices(page, others[i]))[0];
    await tool(page, 'select');
    await pick(page, line);
    expect(await selected(page), off + ' px: the line is picked to begin with').toMatchObject({ id: line });
    const was = await steps(page);
    const v = (await vertices(page, line))[1];
    await drag(page, v, { x: target.x - off, y: target.y });
    await page.waitForFunction(n => MB.history.undo.length > n, was);
    await still(page);
    expect(await selected(page), off + ' px: the line is still the one being worked on').toMatchObject({ id: line });
    expect(near((await vertices(page, line))[1], target, 1), off + ' px: and it landed on the line end').toBe(true);
  }

  // a click on the map of its own, right after all that, still drops the selection
  await click(page, { x: 300, y: 450 });
  expect(await selected(page), 'a click on empty map is still a click on empty map').toBe(null);
});

test('an ordinary drag does not swallow the click that comes after it', async ({ page }) => {
  // The click a drag leaves behind is let go by (the handle it began on has moved away, so the browser sends it to
  // the map). A drag whose click lands on the handle all the same - an ordinary one, where the handle follows the
  // pointer - leaves nothing for that to let go by, so the next click the user makes has to count as their own.
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 280, y: 250 }, { x: 400, y: 250 }] });
  await tool(page, 'select');
  await pick(page, line);
  const was = await steps(page);
  await drag(page, (await vertices(page, line))[1], { x: 430, y: 330 }); // with nothing to catch anywhere near it
  await page.waitForFunction(n => MB.history.undo.length > n, was);
  await still(page);
  expect(await selected(page), 'the object is still the one in hand').toMatchObject({ id: line });

  await click(page, { x: 300, y: 450 });
  expect(await selected(page), 'and the click after it, on empty map, drops the selection').toBe(null);
});

test('the first click after a drag still draws where a tool is armed', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 280, y: 250 }, { x: 400, y: 250 }] });
  await tool(page, 'select');
  await pick(page, line);
  const was = await steps(page);
  await drag(page, (await vertices(page, line))[1], { x: 430, y: 330 });
  await page.waitForFunction(n => MB.history.undo.length > n, was);
  await still(page);

  await tool(page, 'marker');
  await click(page, { x: 320, y: 430 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  const made = (await features(page)).find(f => f.type === 'marker');
  expect(near(await center(page, made.id), { x: 320, y: 430 }, 3), 'the marker is where that click was').toBe(true);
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

test('Ctrl and a click on a midpoint adds no point, not even after a click on a vertex', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  await tool(page, 'select');
  await pick(page, line);
  const n = (await vertices(page, line)).length;
  const mid = await hit(page, line);
  await click(page, (await vertices(page, line))[0]); // a plain click on a vertex, which does nothing by itself
  await page.waitForTimeout(500);
  await page.keyboard.down('Control');
  await click(page, mid);
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  expect((await vertices(page, line)).length, 'Ctrl and a press is the map\'s').toBe(n);
  await page.waitForTimeout(500);
  await click(page, mid);
  await page.waitForFunction(([i, k]) => MB.test.vertices(i).length === k, [line, n + 1]);
});

test('a right-click never takes a marker off the map, and under Select it opens the marker\'s menu', async ({ page }) => {
  await start(page);
  // Drawn with the Marker tool, which stays armed: that is the path where the drawing library used to put every
  // marker into edit mode, and a right-click in edit mode took the marker off the map behind the project's back
  // (#112). While a drawing tool is in hand the right-click opens no menu of its own - it must simply do nothing.
  await tool(page, 'marker');
  await click(page, { x: 400, y: 300 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const marker = (await features(page))[0].id;

  await rightClick(page, await hit(page, marker));
  await page.waitForFunction(() => MB.tools.current === 'marker'); // (still drawing)
  expect((await features(page)).length, 'the marker is still in the project').toBe(1);
  expect(await page.evaluate(i => MB.test.onMap(i), marker), 'and still on the map').toBe(true);

  // and with the marker selected under the Select tool the right-click is its own menu
  await tool(page, 'select');
  await pick(page, marker);
  await rightClick(page, await hit(page, marker));
  await expect(page.locator('.mb-ctx:not(.sub)'), 'the object menu opens').toBeVisible();
  expect((await features(page)).length).toBe(1);
  expect(await page.evaluate(i => MB.test.onMap(i), marker)).toBe(true);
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
  expect(await page.evaluate(i => !!MB.rectRing(MB.test.ring(i)), turned), 'four corners, still turned').toBe(true);
  expect(await page.evaluate(i => MB.isRectRing(MB.test.ring(i), true), turned), 'and square again after the drag').toBe(true);
});

test('the Scale tool resizes from a handle, keeps the shape with Shift, works from the center with Alt, and Escape puts it back', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: BOX });
  await tool(page, 'select');
  await pick(page, poly);
  await tool(page, 'scale');
  await expect(page.locator('.mb-scale-box')).toBeVisible();
  expect(await page.locator('.mb-scale-h').count(), 'eight handles around it').toBe(8);

  const before = box(await vertices(page, poly));
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 80, 60);
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'scale'));
  const grown = box(await vertices(page, poly));
  expect(grown.w, 'the box grew with the handle').toBeGreaterThan(before.w + 60);
  expect(grown.h).toBeGreaterThan(before.h + 40);

  // Shift: both sides by the same factor, so the shape is kept
  const kept = box(await vertices(page, poly));
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 60, 0, { modifiers: ['Shift'] });
  const uniform = box(await vertices(page, poly));
  expect(uniform.w, 'it grew').toBeGreaterThan(kept.w + 20);
  expect(Math.abs(uniform.w / uniform.h - kept.w / kept.h), 'in its own proportions').toBeLessThan(0.05);

  // Alt: out from the middle, which stays where it is
  const around = box(await vertices(page, poly));
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 40, 30, { modifiers: ['Alt'] });
  const altered = box(await vertices(page, poly));
  expect(altered.w).toBeGreaterThan(around.w + 20);
  expect(Math.abs(altered.cx - around.cx) + Math.abs(altered.cy - around.cy), 'its middle did not move').toBeLessThanOrEqual(3);

  // Esc while the handle is held: back exactly as it was
  const latlngs = (await features(page))[0].latlngs;
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 70, 70, { escape: true });
  expect((await features(page))[0].latlngs, 'put back corner for corner').toEqual(latlngs);
});

test('the rotate knob turns the selection with a readout, Shift keeps it to 15 degree steps, and Properties sets the angle', async ({ page }) => {
  await start(page);
  const rect = await addFeature(page, { type: 'rectangle', points: BOX });
  await tool(page, 'select');
  await pick(page, rect);
  await tool(page, 'scale');
  await expect(page.locator('.mb-rot-h')).toBeVisible();

  const readout = page.locator('#map .mb-measure-tip').filter({ hasText: '°' });
  await dragHandle(page, '.mb-rot-h', 120, 90, {
    modifiers: ['Shift'],
    during: async () => { await expect(readout, 'the angle is read out while it turns').toBeVisible(); }
  });
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'rotate'));
  const turned = await angle(page, rect);
  const off = turned % 15;
  expect(Math.min(off, 15 - off), 'it landed on a whole 15 degree step (angle ' + turned + ')').toBeLessThan(0.6);
  await expect(readout, 'and the readout goes when the knob is let go').toBeHidden();

  // the angle typed in Properties turns it there exactly
  await tool(page, 'select');
  await pick(page, rect);
  await typeInto(page, sliderBox(page, '#propRot'), 45);
  await page.waitForFunction(i => Math.abs(MB.test.angle(i) - 45) < 0.6, rect);
  expect(Math.abs(await angle(page, rect) - 45)).toBeLessThan(0.6);
});

test('a circle takes its radius from the handle on its edge and from the Properties field', async ({ page }) => {
  await start(page);
  const circle = await addFeature(page, { type: 'circle', at: { x: 400, y: 300 }, radius: 300 });
  await tool(page, 'select');
  await pick(page, circle);

  // the handle sits on the circle's edge: dragging it out makes the circle wider
  const pxRadius = async () => { const o = await page.evaluate(i => ({ c: MB.test.center(i), e: MB.test.hitPoint(i) }), circle); return o.e.x - o.c.x; };
  const was = await pxRadius(), wasMeters = (await features(page))[0].radius;
  await drag(page, await hit(page, circle), { x: 400 + was + 60, y: 300 });
  await page.waitForFunction(m => MB.serializeProject().features[0].radius > m, wasMeters);
  expect(Math.abs(await pxRadius() - (was + 60)), 'as far out as the handle was dragged').toBeLessThanOrEqual(3);

  // and the field says it exactly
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

test('a style is copied from one object and pasted onto another', async ({ page }) => {
  await start(page);
  const a = await addFeature(page, { type: 'polygon', points: BOX });
  const b = await addFeature(page, { type: 'polygon', points: [{ x: 520, y: 250 }, { x: 640, y: 250 }, { x: 640, y: 360 }, { x: 520, y: 360 }] });
  await tool(page, 'select');

  // the first one given a look of its own, so what the second takes can only have come from it
  await pick(page, a);
  await page.locator('#propsBody [data-k="color"]').fill('#00ff88');
  await page.locator('#propsBody [data-k="fillColor"]').fill('#00ff88');
  await page.locator('#propsBody [data-k="dash"]').selectOption('dotted');
  await typeInto(page, sliderBox(page, '#propsBody [data-k="weight"]'), 7);
  await page.waitForFunction(i => {
    const s = MB.serializeProject().features.find(f => f.id === i).style;
    return s.dash === 'dotted' && s.color === '#00ff88' && s.weight === 7;
  }, a);
  const other = (await features(page)).find(f => f.id === b).style;
  expect(other, 'the second one still looks as it was').toMatchObject({ color: '#e4572e', weight: 3, dash: 'solid' });

  await page.locator('#propsBody [data-act="copy-style"]').click();
  await expect(page.locator('#mb-toast.show')).toContainText('Style copied');

  await pick(page, b);
  await page.locator('#propsBody [data-act="paste-style"]').click();
  await page.waitForFunction(i => MB.serializeProject().features.find(f => f.id === i).style.dash === 'dotted', b);
  const [fa, fb] = await features(page);
  expect(fb.style, 'the whole look came with it, not just one field').toMatchObject({
    color: '#00ff88', fillColor: '#00ff88', weight: 7, dash: 'dotted'
  });
  expect(fb.style.color).toBe(fa.style.color);
});

test('a locked object is picked and read, but not changed, moved or deleted', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: LINE });
  await page.evaluate(i => MB.setFeatureLocked(i, true), line);
  await tool(page, 'select');

  await pick(page, line);
  expect(await selected(page), 'a locked object still shows its properties').toMatchObject({ id: line });
  await expect(page.locator('#propsBody'), 'read only, and it says so').toHaveClass(/props-locked/);
  await expect(page.locator('#propsBody .lock-note')).toBeVisible();
  await expect(page.locator('#propsBody [data-k="color"]')).toBeDisabled();

  await page.locator('#map').press('Delete');
  await expect(page.locator('#mb-toast.show')).toContainText('locked');
  expect((await features(page)).length).toBe(1);

  // the Move tool drags the map under it instead, so what the object is made of is what says it did not move
  const before = (await features(page))[0].latlngs;
  await tool(page, 'move');
  await drag(page, await hit(page, line), { x: 600, y: 430 });
  expect((await features(page))[0].latlngs, 'the drag moved nothing').toEqual(before);
});

test('a grouped layer is picked, moved, resized and deleted as one object', async ({ page }) => {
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

  // resized as one: the box is around both, and both grow
  await tool(page, 'scale');
  await expect(page.locator('.mb-scale-box')).toBeVisible();
  const wasA = box(after.a), wasB = box(after.b);
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 70, 50);
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'scale group'));
  expect(box(await vertices(page, a)).w, 'the first grew').toBeGreaterThan(wasA.w + 5);
  expect(box(await vertices(page, b)).w, 'and so did the second').toBeGreaterThan(wasB.w + 5);

  // and deleted as one
  await tool(page, 'select');
  await pick(page, a);
  await page.locator('#map').press('Delete');
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
});

test('style changes made in Properties reach the object: a filled shape takes a click inside it, an unfilled one does not', async ({ page }) => {
  await start(page);
  const poly = await addFeature(page, { type: 'polygon', points: BOX });
  await tool(page, 'select');
  await pick(page, poly);

  // the border and the fill, as the panel sets them
  await page.locator('#propsBody [data-k="color"]').fill('#00ff88');
  await page.locator('#propsBody [data-k="dash"]').selectOption('dashed');
  await page.locator('#propsBody [data-k="fillPattern"]').selectOption('hachure');
  await typeInto(page, sliderBox(page, '#propsBody [data-k="weight"]'), 6);
  await typeInto(page, sliderBox(page, '#propsBody [data-k="opacity"]'), 50); // (the box beside it reads out percent)
  await page.waitForFunction(() => {
    const s = MB.serializeProject().features[0].style;
    return s.dash === 'dashed' && s.fillPattern === 'hachure' && s.weight === 6 && s.opacity === 0.5 && s.color === '#00ff88';
  });
  expect((await features(page))[0].style).toMatchObject({ color: '#00ff88', dash: 'dashed', fillPattern: 'hachure', weight: 6, opacity: 0.5, fill: true });

  const inside = await center(page, poly);
  await page.keyboard.press('Escape');
  await click(page, inside);
  expect(await selected(page), 'the fill takes the click').toMatchObject({ id: poly });

  // fill off: the click goes through to the map
  await page.locator('#propsBody [data-k="fill"]').uncheck();
  await page.waitForFunction(() => MB.serializeProject().features[0].style.fill === false);
  await page.keyboard.press('Escape');
  await click(page, inside);
  expect(await selected(page), 'with no fill there is nothing to pick inside it').toBe(null);
});

test('lines and shapes are converted and joined from Properties', async ({ page }) => {
  await start(page);
  await tool(page, 'select');
  // a line closed into a polygon, and back into a line
  const line = await addFeature(page, { type: 'line', points: LINE });
  await pick(page, line);
  await page.locator('#propsBody [data-act="convert"]').click();
  await page.waitForFunction(() => MB.serializeProject().features[0].type === 'polygon');
  expect((await vertices(page, line)).length).toBe(3);
  await page.locator('#propsBody [data-act="convert"]').click();
  await page.waitForFunction(() => MB.serializeProject().features[0].type === 'line');
  expect((await vertices(page, line)).length, 'the outline, opened up again').toBe(4);

  // two lines that meet at a point, joined into one
  await page.evaluate(() => { MB.clearAll(); MB.createLayer('Layer 1'); MB.resetHistory(); });
  const a = await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 400, y: 250 }] });
  const b = await addFeature(page, { type: 'line', points: [{ x: 400, y: 250 }, { x: 460, y: 330 }] });
  await pick(page, a);
  await pick(page, b, true);
  expect(await multi(page)).toBe(2);
  await page.locator('#propsBody [data-act="join"]').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const joined = (await features(page))[0];
  expect(joined.type).toBe('line');
  expect((await vertices(page, joined.id)).length).toBe(3);

  // two overlapping shapes, joined into their outline
  await page.evaluate(() => { MB.clearAll(); MB.createLayer('Layer 1'); MB.resetHistory(); });
  const p1 = await addFeature(page, { type: 'polygon', points: BOX });
  const p2 = await addFeature(page, { type: 'polygon', points: [{ x: 380, y: 300 }, { x: 520, y: 300 }, { x: 520, y: 420 }, { x: 380, y: 420 }] });
  await pick(page, p1, false);
  await pick(page, p2, true);
  expect(await multi(page)).toBe(2);
  await page.locator('#propsBody [data-act="join-shapes"]').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const union = (await features(page))[0];
  expect(union.type).toBe('polygon');
  const outline = box(await vertices(page, union.id));
  expect(outline.x0, 'the outline reaches the first shape\'s far side').toBeLessThanOrEqual(302);
  expect(outline.x1, 'and the second\'s').toBeGreaterThanOrEqual(518);
  expect((await vertices(page, union.id)).length, 'with the corners of both').toBeGreaterThan(4);
});

test('an image on the ground is moved by its handle, resized and turned', async ({ page }) => {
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
  expect(near(await center(page, id), { x: before.x + 90, y: before.y + 60 }, 3), 'the image followed its handle').toBe(true);

  // resized and turned with the Scale tool
  await tool(page, 'scale');
  await dragHandle(page, '.mb-scale-h[data-h="se"]', 60, 60);
  await page.waitForFunction(() => MB.serializeProject().features[0].svg.width > 600);
  await dragHandle(page, '.mb-rot-h', 100, 70);
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'rotate'));
  const turned = await angle(page, id);
  expect(turned, 'it is turned now').toBeGreaterThan(1);
  // and it is really drawn turned, not merely written down as turned
  expect(Math.abs(await shownAngle(page, id) - turned), 'the picture on the map is turned that far').toBeLessThan(1);
});

test('a text is turned by the angle in Properties, and keeps it across a save and an open', async ({ page }) => {
  await start(page);
  await tool(page, 'text');
  await click(page, { x: 400, y: 300 });
  await expect(page.locator('#map textarea[data-mb-text]')).toBeFocused();
  await page.keyboard.type('Turned');
  await tool(page, 'select');
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const id = (await features(page))[0].id;

  await pick(page, id);
  await typeInto(page, sliderBox(page, '#propRot'), 30);
  await page.waitForFunction(i => MB.test.angle(i) === 30, id);
  expect((await features(page))[0].rotation, 'the angle is part of the project').toBe(30);
  expect(Math.abs(await shownAngle(page, id) - 30), 'and the box on the map is drawn turned that far').toBeLessThan(1);

  await page.evaluate(() => MB.loadProject(MB.serializeProject()));
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const again = (await features(page))[0];
  expect(again.rotation).toBe(30);
  expect(await angle(page, again.id), 'and the text on the map is still turned').toBe(30);
  expect(Math.abs(await shownAngle(page, again.id) - 30), 'drawn turned after the project was opened again').toBeLessThan(1);
});
