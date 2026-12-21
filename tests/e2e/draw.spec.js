// Drawing in a real browser: every tool puts the object the user asked for where they clicked, in the next palette
// color, as one undo step - markers, lines (closed ones become polygons), polygons, the rectangle's three modes,
// circles with a typed radius, preset shapes, icon markers and images - with snapping, the tool keys and the tool
// hint. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, dblclick, drag, tool, features, selected, steps, addFeature, near, still, view } = require('./support/app');

guard(test);

const current = page => page.evaluate(() => MB.tools.current);
const center = (page, id) => page.evaluate(i => MB.test.center(i), id);
const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const ring = (page, id) => page.evaluate(i => MB.test.ring(i), id);
const count = async (page, n) => { await page.waitForFunction(k => MB.serializeProject().features.length === k, n); };
// What an object covers on screen: its corners and how wide and tall it is.
const box = vs => {
  const xs = vs.map(v => v.x), ys = vs.map(v => v.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
};
// The pointer moved onto a point of the map, without clicking (what arms the snapping for the next click).
async function hover(page, p) {
  const q = await at(page, p);
  await page.mouse.move(q.x, q.y);
}
// "Snap to other shapes" in Settings, ticked or unticked as the user would (nothing is drawn or picked in between).
async function setSnapping(page, on) {
  await page.locator('.tabs button[data-tab="settings"]').click();
  const box = page.locator('#setSnap');
  if (on) await box.check(); else await box.uncheck();
  await page.waitForFunction(v => MB.state.snapping === v, on);
}
// One image in the library, so the image tool has something to place.
const LIB = () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#44aaff"/></svg>';
  MB.state.svgLibrary = { e2e: { id: 'e2e', name: 'Box.svg', kind: 'vector', aspect: 1, dataUrl: MB.svgDataUrl(svg) } };
  if (MB.ui && MB.ui.renderSvgPanel) MB.ui.renderSvgPanel();
};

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
  const pts = [{ x: 300, y: 250 }, { x: 400, y: 250 }, { x: 460, y: 330 }], last = { x: 520, y: 400 };
  for (const p of pts) await click(page, p);
  await dblclick(page, last);
  await count(page, 1);

  const line = (await features(page))[0];
  expect(line.type).toBe('line');
  const vs = await vertices(page, line.id);
  expect(vs.length, 'the three clicked points and the one the double-click finished on').toBe(4);
  pts.forEach((p, i) => expect(near(vs[i], p, 2), 'vertex ' + i + ' where it was clicked').toBe(true));
  expect(near(vs[3], last, 2), 'the last vertex where the double-click was').toBe(true);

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
  const pts = [{ x: 300, y: 240 }, { x: 440, y: 260 }, { x: 380, y: 380 }];
  await click(page, pts[0]);
  await click(page, pts[1]);
  await dblclick(page, pts[2]);
  await count(page, 1);

  const f = (await features(page))[0];
  expect(f.type).toBe('polygon');
  const vs = await vertices(page, f.id);
  expect(vs.length, 'the two clicks and the double-click that closed it').toBe(3);
  pts.forEach((p, i) => expect(near(vs[i], p, 2), 'vertex ' + i + ' where it was clicked').toBe(true));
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
  const corners = box(await vertices(page, f.id));
  expect(Math.abs(corners.x0 - 300) + Math.abs(corners.y0 - 230) + Math.abs(corners.x1 - 420) + Math.abs(corners.y1 - 330),
    'its corners are the two that were clicked').toBeLessThanOrEqual(4);
  expect(await page.evaluate(i => !MB.rectRing(MB.test.ring(i)), f.id), 'the diagonal mode draws an upright rectangle').toBe(true);

  // the center mode: the first click is the middle, the second a corner
  await page.evaluate(() => MB.rectDraw.setMode('center'));
  await click(page, { x: 560, y: 280 });
  await click(page, { x: 620, y: 330 });
  await count(page, 2);
  f = (await features(page))[1];
  expect(near(await center(page, f.id), { x: 560, y: 280 }, 2), 'drawn around the first click').toBe(true);
  const half = box(await vertices(page, f.id));
  expect(Math.abs(half.w - 120), 'as wide either side of the center as the corner it was dragged to').toBeLessThanOrEqual(3);
  expect(Math.abs(half.h - 100)).toBeLessThanOrEqual(3);

  // three points: one side, then the depth - a rectangle at an angle
  await page.evaluate(() => MB.rectDraw.setMode('three'));
  await click(page, { x: 300, y: 400 });
  await click(page, { x: 420, y: 450 });
  await click(page, { x: 380, y: 520 });
  await count(page, 3);
  f = (await features(page))[2];
  expect(f.type).toBe('rectangle');
  expect(await page.evaluate(i => !!MB.rectRing(MB.test.ring(i)), f.id), 'a three-point rectangle is not axis-aligned').toBe(true);
  // two of its corners are the first two clicks, and its sides follow the side they drew: along it or square to it,
  // which for a rectangle is the same claim (an upright one, or one at any other angle, is 22 degrees off and fails)
  const side = [{ x: 300, y: 400 }, { x: 420, y: 450 }];
  const turnedCorners = await vertices(page, f.id);
  side.forEach(p => expect(turnedCorners.some(c => near(c, p, 2)), `a corner sits on the click at ${p.x}, ${p.y}`).toBe(true));
  const drawnAt = await page.evaluate(ps => MB.ringAngle(ps.map(p => MB.test.toLatLng(p.x, p.y))), side);
  const turnedTo = await page.evaluate(i => MB.test.angle(i), f.id);
  const off = Math.abs(((turnedTo - drawnAt) % 90 + 90) % 90);
  expect(Math.min(off, 90 - off), `drawn at ${drawnAt}, the rectangle lies at ${turnedTo}`).toBeLessThan(2);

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
  const pxRadius = async id => { const o = await page.evaluate(i => ({ c: MB.test.center(i), e: MB.test.hitPoint(i) }), id); return o.e.x - o.c.x; };
  expect(Math.abs(await pxRadius(f.id) - 100), 'as wide as the radius that was dragged out').toBeLessThanOrEqual(2);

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

  // nothing typed: the center, the pointer dragged 80 px out, then Enter finishes it
  await page.locator('.radius-clear').click();
  await click(page, { x: 320, y: 480 });
  await hover(page, { x: 400, y: 480 });
  await page.locator('#radiusInput').click();
  await page.keyboard.press('Enter');
  await count(page, 4);
  const last = (await features(page))[3];
  expect(last.type).toBe('circle');
  expect(Math.abs(await pxRadius(last.id) - 80), 'as wide as the pointer was dragged out').toBeLessThanOrEqual(2);
});

test('a preset shape is dragged out as a box, keeps its proportions with Shift, and has a default size', async ({ page }) => {
  await start(page);
  await page.locator('#shapeBtn').click(); // the palette beside the toolbar
  await page.locator('#shapePalette [data-shape="hexagon"]').click();
  expect(await current(page)).toBe('shape');

  await drag(page, { x: 300, y: 220 }, { x: 420, y: 340 });
  await count(page, 1);
  const f = (await features(page))[0];
  expect(f.type).toBe('polygon');
  expect(f.name).toBe('Hexagon');
  const vs = await vertices(page, f.id);
  expect(vs.length, 'a hexagon has six corners').toBe(6);
  const dragged = box(vs);
  expect(Math.abs(dragged.x0 - 300) + Math.abs(dragged.y0 - 220) + Math.abs(dragged.x1 - 420) + Math.abs(dragged.y1 - 340),
    'it fills the box that was dragged').toBeLessThanOrEqual(4);

  // a click alone: the default size (120 px across), in the shape's own proportions
  await click(page, { x: 560, y: 300 });
  await count(page, 2);
  const plain = box(await vertices(page, (await features(page))[1].id));
  expect(Math.abs(plain.w - 120)).toBeLessThanOrEqual(2);

  // Shift while dragging: the shape's own proportions again, whatever box the pointer drew
  await drag(page, { x: 300, y: 420 }, { x: 420, y: 540 }, { modifiers: ['Shift'] });
  await count(page, 3);
  const shifted = box(await vertices(page, (await features(page))[2].id));
  expect(Math.abs(shifted.w / shifted.h - plain.w / plain.h), 'the same shape as one placed by a click').toBeLessThan(0.05);
  expect(Math.abs(dragged.w / dragged.h - 1), 'while a plain drag takes the box as drawn').toBeLessThan(0.05);

  // a double-click is one shape, not two, and does not zoom the map
  const zoom = (await view(page)).zoom;
  await dblclick(page, { x: 620, y: 470 });
  await count(page, 4);
  await still(page);
  expect((await features(page)).length).toBe(4);
  expect((await view(page)).zoom, 'drawing shapes, a double-click draws and does not zoom').toBe(zoom);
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

test('an image from the library is placed by the next click, pinned or laid on the ground', async ({ page }) => {
  await start(page);
  await page.evaluate(LIB);
  await tool(page, 'svg');
  await click(page, { x: 380, y: 300 });
  await count(page, 1);

  let f = (await features(page))[0];
  expect(f.type).toBe('svg');
  expect(f.svg.mode, 'a symbol, the same size at every zoom').toBe('pin');
  expect(near(await center(page, f.id), { x: 380, y: 300 }, 2)).toBe(true);

  // the same image laid on the ground instead, as the Images panel's placement default says
  await page.locator('.tabs button[data-tab="svg"]').click();
  await page.locator('#tab-svg [data-mode="ground"]').click();
  await page.locator('#svgDefWidth').fill('500');
  await page.locator('#svgDefWidth').blur();
  await page.locator('#tab-svg .svg-card[data-id="e2e"]').click();
  expect(await current(page)).toBe('svg');
  await click(page, { x: 560, y: 380 });
  await count(page, 2);

  f = (await features(page))[1];
  expect(f.svg.mode, 'a picture on the ground, in meters').toBe('ground');
  expect(f.svg.width).toBe(500);
  expect(await page.evaluate(i => MB.test.onMap(i), f.id)).toBe(true);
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

test('a point drawn near another shape snaps to its line end, its vertices and its edges', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await click(page, { x: 400, y: 250 });
  await dblclick(page, { x: 460, y: 330 });
  await count(page, 1);
  const first = (await features(page))[0].latlngs;
  const tip = page.locator('.mb-snap-tip');

  // each kind of snap says what it caught, and the point taken is the one it caught
  const snapTo = async (where, what, expected) => {
    await click(page, { x: 300, y: 430 }); // the new line's first point, clear of everything
    await hover(page, where);
    await expect(tip, 'the snap indicator says what it caught').toHaveText(what);
    await click(page, where);
    await dblclick(page, { x: 320, y: 500 });
    const n = (await features(page)).length;
    const made = (await features(page))[n - 1];
    if (expected) expect(made.latlngs[1], 'the vertex is the point it snapped to, exactly').toEqual(expected);
    return made;
  };
  await snapTo({ x: 464, y: 334 }, 'line end', first[2]);
  await snapTo({ x: 404, y: 254 }, 'vertex', first[1]);
  const onEdge = await snapTo({ x: 350, y: 255 }, 'on edge', null);
  // an edge snap lands on the line between its two vertices, not on either of them
  const pt = await page.evaluate(i => MB.test.vertices(i)[1], onEdge.id);
  expect(near(pt, { x: 350, y: 250 }, 2), 'pulled onto the edge it was over').toBe(true);
});

test('with snapping switched off in Settings, nothing snaps', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setSnap').uncheck();
  expect(await page.evaluate(() => MB.state.snapping), 'the setting is off').toBe(false);

  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const end = (await features(page))[0].latlngs[1];

  // a second line, the same tool still armed, with its second point 8 px from the first line's end
  await click(page, { x: 300, y: 360 });
  await hover(page, { x: 408, y: 254 });
  await click(page, { x: 408, y: 254 });
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);

  expect((await features(page))[1].latlngs[1], 'the point stays where it was put').not.toEqual(end);
});

test('the setting takes hold while a tool is armed: off, the next line ignores the one before it; on again, it catches', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const [head, end] = (await features(page))[0].latlngs; // its two ends
  const tip = page.locator('.mb-snap-tip');

  // unticked with the Line tool still in hand, and nothing drawn in between
  await setSnapping(page, false);
  expect(await current(page), 'the tool is still armed').toBe('line');
  await click(page, { x: 300, y: 360 });
  await hover(page, { x: 408, y: 254 });
  await expect(tip, 'nothing is caught while the setting is off').toBeHidden();
  await click(page, { x: 408, y: 254 });
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);
  expect((await features(page))[1].latlngs[1], 'the point stays where it was put').not.toEqual(end);

  // and ticked again, still without changing tools (at the first line's other end: the second line left a vertex of
  // its own beside the one above)
  await setSnapping(page, true);
  await click(page, { x: 520, y: 430 });
  await hover(page, { x: 304, y: 254 });
  await expect(tip, 'the indicator says what it caught again').toHaveText('line end');
  await click(page, { x: 304, y: 254 });
  await dblclick(page, { x: 560, y: 490 });
  await count(page, 3);
  expect((await features(page))[2].latlngs[1], 'and the point is the line end it caught').toEqual(head);
});

test('a selected line stops snapping the moment the setting is unticked, and its vertex lands where it is dropped', async ({ page }) => {
  await start(page);
  const target = await addFeature(page, { type: 'line', points: [{ x: 500, y: 250 }, { x: 560, y: 330 }] });
  const edited = await addFeature(page, { type: 'line', points: [{ x: 300, y: 450 }, { x: 380, y: 300 }] });
  await tool(page, 'select');

  // picked first, the setting changed afterwards: its edit handles are already out
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), edited));
  expect(await selected(page)).toMatchObject({ id: edited, type: 'line' });
  await setSnapping(page, false);
  expect(await selected(page), 'it is still the selected object').toMatchObject({ id: edited });

  const corner = (await vertices(page, target))[0]; // the other line's first vertex: 5 px from where each drag ends
  const point = async () => (await ring(page, target))[0];
  const dragVertex = async to => {
    const was = await steps(page);
    await drag(page, (await vertices(page, edited))[1], to);
    await page.waitForFunction(n => MB.history.undo.length === n, was + 1);
  };

  await dragVertex({ x: corner.x + 5, y: corner.y + 5 });
  expect(near((await vertices(page, edited))[1], { x: corner.x + 5, y: corner.y + 5 }, 3), 'the vertex stays where it was dropped').toBe(true);
  expect(await ring(page, edited), 'and never on the other line\'s vertex').not.toContainEqual(await point());

  // ticked again with the same object still selected: its handles catch once more
  await setSnapping(page, true);
  await dragVertex({ x: corner.x - 5, y: corner.y - 5 });
  expect(await ring(page, edited), 'pulled onto the other line\'s vertex').toContainEqual(await point());
});

test('with snapping off, a marker dragged with the Move tool past a line end is dropped where it is let go', async ({ page }) => {
  await start(page);
  await setSnapping(page, false);
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 250 }, { x: 560, y: 330 }] });
  const pin = await addFeature(page, { type: 'marker', at: { x: 330, y: 430 } });
  // picked with the Move tool in hand, so the pin is only ever dragged whole - never put into edit mode
  await tool(page, 'move');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), pin));
  expect(await selected(page)).toMatchObject({ id: pin, type: 'marker' });

  const corner = (await vertices(page, line))[1];
  const end = (await ring(page, line))[1];
  // the pin is held by its head, above the point it stands on: the grip travels the same way the point has to
  const dragTo = async to => {
    const from = await page.evaluate(i => MB.test.hitPoint(i), pin), stands = await center(page, pin), was = await steps(page);
    await drag(page, from, { x: from.x + (to.x - stands.x), y: from.y + (to.y - stands.y) }, { steps: 16 });
    await page.waitForFunction(n => MB.history.undo.length === n, was + 1);
  };

  // dropped 5 px short of the line's end: close enough for the magnet, were it on
  await dragTo({ x: corner.x + 5, y: corner.y + 5 });
  expect(near(await center(page, pin), { x: corner.x + 5, y: corner.y + 5 }, 3), 'the pin stands where it was let go').toBe(true);
  expect((await ring(page, pin))[0], 'not pulled onto the line end').not.toEqual(end);

  // ticked again while it is still the object being moved: the magnet is back
  await setSnapping(page, true);
  await dragTo({ x: corner.x - 5, y: corner.y - 5 });
  expect((await ring(page, pin))[0], 'pulled onto the line end').toEqual(end);
});

test('every tool has its key, and the same key again puts the tool away', async ({ page }) => {
  await start(page);
  await page.evaluate(LIB); // the image tool needs something to place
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
  await still(page);
  expect((await view(page)).zoom, 'the double-click that finished it did not zoom').toBe(14);
  expect(await page.evaluate(() => MB.test.moving()), 'and started no zoom either').toBe(false);

  await tool(page, 'select');
  await dblclick(page, { x: 400, y: 300 });
  await page.waitForFunction(() => MB.test.view().zoom === 15);
});
