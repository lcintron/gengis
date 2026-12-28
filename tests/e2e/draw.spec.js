// Drawing in a real browser: every tool puts the object the user asked for where they clicked, in the next palette
// color, as one undo step - markers, lines (closed ones become polygons), polygons, the rectangle's three modes,
// circles with a typed radius, preset shapes, icon markers and images - with snapping, the tool keys and the tool
// hint. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, dblclick, drag, touchDrag, tool, features, selected, steps, addFeature, near, still, view } = require('./support/app');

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
/* The gestures below are sent by hand, because Playwright's own input has no pen and no hovering finger. Each one
 * sends its events to whatever is drawn at that point of the page, which is where a real pointer's events land:
 * sent to #map instead they would start above everything that listens for them - events go up from where they
 * land, never down - and the map would hear nothing at all.
 */
// A finger's tap as the browser really sends it: the pointer events of the touch, then the compatibility mouse
// events a page is given once the touch is over (which carry no pointer type at all), then the click - itself a
// pointer event that says it came from a finger.
async function tap(page, p) {
  const box = await page.locator('#map').boundingBox();
  await page.evaluate(([b, a]) => {
    const where = { clientX: b.x + a.x, clientY: b.y + a.y, bubbles: true, cancelable: true, composed: true };
    const el = document.elementFromPoint(where.clientX, where.clientY) || document.getElementById('map');
    const finger = (t, buttons) => el.dispatchEvent(new PointerEvent(t, Object.assign({}, where, { pointerId: 11, pointerType: 'touch', isPrimary: true, button: 0, buttons })));
    const asMouse = (t, buttons) => el.dispatchEvent(new MouseEvent(t, Object.assign({}, where, { button: 0, buttons })));
    finger('pointerdown', 1);
    finger('pointerup', 0);
    asMouse('mousemove', 0);
    asMouse('mousedown', 1);
    asMouse('mouseup', 0);
    finger('click', 0);
  }, [{ x: box.x, y: box.y }, p]);
}

// A pen hovering above the glass, as the browser sends it: pointer events of type pen with no button down, and the
// mouse events a page is given for a pointer that has a place of its own.
async function penHover(page, p) {
  const box = await page.locator('#map').boundingBox();
  await page.evaluate(([b, a]) => {
    const where = { clientX: b.x + a.x, clientY: b.y + a.y, bubbles: true, cancelable: true, composed: true, button: -1, buttons: 0 };
    const el = document.elementFromPoint(where.clientX, where.clientY) || document.getElementById('map');
    el.dispatchEvent(new PointerEvent('pointermove', Object.assign({ pointerId: 3, pointerType: 'pen', isPrimary: true }, where)));
    el.dispatchEvent(new MouseEvent('mousemove', where));
  }, [{ x: box.x, y: box.y }, p]);
}

// A finger put down somewhere, without the rest of a tap.
async function fingerDown(page, p) {
  const box = await page.locator('#map').boundingBox();
  await page.evaluate(([b, a]) => {
    const where = { clientX: b.x + a.x, clientY: b.y + a.y, bubbles: true, cancelable: true, composed: true };
    const el = document.elementFromPoint(where.clientX, where.clientY) || document.getElementById('map');
    el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 12, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1 }, where)));
  }, [{ x: box.x, y: box.y }, p]);
}

// Whether the snap indicator is really showing. Its element can be in the map and see-through, so its presence
// alone says nothing - and it does not stay: hiding the indicator takes the marker off the map and the element goes
// with it a moment later. Both halves are therefore asked in the page in one go: found and read in the same frame,
// where it cannot go away in between (asked as a locator, counted first and read after, a run waits out its whole
// timeout on the reading whenever the element goes between the two).
async function snapShowing(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.mb-snap-tip');
    return !!el && getComputedStyle(el).opacity !== '0';
  });
}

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
// A point object (a pin, a text box) dragged so that its point lands on `to`, and the step that saves the move. The
// grip is where a click picks it - a pin is held by its head, above the point it stands on - so the grip travels the
// way the point has to.
async function dragPoint(page, id, to, opts) {
  const from = await page.evaluate(i => MB.test.hitPoint(i), id), stands = await center(page, id), was = await steps(page);
  await drag(page, from, { x: from.x + (to.x - stands.x), y: from.y + (to.y - stands.y) }, Object.assign({ steps: 16 }, opts));
  await page.waitForFunction(n => MB.history.undo.length === n, was + 1);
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

test('a click on a point already placed is that point\'s: it finishes a line, and a shape swallows it', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await click(page, { x: 420, y: 300 });
  await click(page, { x: 423, y: 303 }); // slowly, back on the point just placed: the line ends there
  await count(page, 1);
  expect((await vertices(page, (await features(page))[0].id)).length, 'two points, and none of them placed twice').toBe(2);

  // the two clicks of a double-click rarely land on the very same pixel, and a few pixels out is still that point
  await click(page, { x: 300, y: 400 });
  await click(page, { x: 440, y: 420 });
  await click(page, { x: 443, y: 423 });
  await count(page, 2);
  expect((await vertices(page, (await features(page))[1].id)).length).toBe(2);

  // a shape is not a line: a click on a point already placed adds nothing, and on its first point it closes
  await tool(page, 'polygon');
  await click(page, { x: 300, y: 500 });
  await click(page, { x: 420, y: 500 });
  await click(page, { x: 423, y: 503 });
  await click(page, { x: 420, y: 580 });
  await click(page, { x: 302, y: 502 }); // back on the first point
  await count(page, 3);
  expect((await vertices(page, (await features(page))[2].id)).length, 'the three it was given').toBe(3);
});

test('the double-click that finishes a shape never zooms the map, and the map has its zoom back after', async ({ page }) => {
  await start(page);
  const zoom = (await view(page)).zoom;
  // "Keep drawing tool active" off: the shape finished hands the tool back to Select, on that very press
  await page.evaluate(() => { MB.state.continueDrawing = false; });
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 420, y: 300 });
  await count(page, 1);
  await still(page);
  expect(await current(page), 'the tool handed back').toBe('select');
  expect((await view(page)).zoom, 'and the double-click that finished the line did not zoom').toBe(zoom);

  // and with the tool kept in hand
  await page.evaluate(() => { MB.state.continueDrawing = true; });
  await tool(page, 'polygon');
  await click(page, { x: 300, y: 400 });
  await click(page, { x: 440, y: 400 });
  await dblclick(page, { x: 440, y: 480 });
  await count(page, 2);
  await still(page);
  expect((await view(page)).zoom).toBe(zoom);

  // the map's own double-click zoom is back as soon as the tool is put away
  await tool(page, 'select');
  await dblclick(page, { x: 320, y: 300 });
  await page.waitForFunction(z => MB.test.view().zoom === z + 1, zoom);
});

test('Shift and a click place a point, while Shift and a drag still zooms the map to a box', async ({ page }) => {
  await start(page);
  await tool(page, 'marker');
  await page.keyboard.down('Shift');
  await click(page, { x: 360, y: 280 });
  await page.keyboard.up('Shift');
  await count(page, 1);
  expect(near(await center(page, (await features(page))[0].id), { x: 360, y: 280 }, 2), 'where the click was').toBe(true);

  // the drag is the map's own, as it has always been
  const zoom = (await view(page)).zoom;
  await tool(page, 'line');
  await click(page, { x: 300, y: 300 });
  await drag(page, { x: 380, y: 320 }, { x: 520, y: 430 }, { modifiers: ['Shift'] });
  await still(page);
  expect((await view(page)).zoom, 'zoomed into the box it drew').toBeGreaterThan(zoom);
  expect((await features(page)).length, 'and nothing was placed by it').toBe(1);
});

test('Shift with the right or the middle button places no point and no marker', async ({ page }) => {
  await start(page);
  const others = async () => {
    await page.keyboard.down('Shift');
    await click(page, { x: 420, y: 320 }, { button: 'middle' });
    await click(page, { x: 460, y: 340 }, { button: 'right' });
    await page.keyboard.up('Shift');
    await page.waitForTimeout(100);
  };
  await tool(page, 'line');
  await click(page, { x: 300, y: 300 });
  await others();
  expect(await page.evaluate(() => MB.edit.draw.state().pts.length), 'the one point of the line').toBe(1);
  await tool(page, 'marker');
  await others();
  expect(await features(page), 'and no marker').toEqual([]);
});

test('Shift held through the double-click that finishes a line leaves nothing behind for the next one', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 400 });
  await click(page, { x: 400, y: 400 });
  const q = await at(page, { x: 500, y: 450 });
  await page.keyboard.down('Shift');
  await page.mouse.dblclick(q.x, q.y); // every click of it is swallowed by the engine's box zoom
  await page.keyboard.up('Shift');
  await count(page, 1);
  expect((await vertices(page, (await features(page))[0].id)).length, 'the three points it was given').toBe(3);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => MB.edit.draw.state().pts.length), 'and nothing is left over').toBe(0);
  await click(page, { x: 600, y: 300 });
  expect(await page.evaluate(() => MB.edit.draw.state().pts.length), 'the next line starts with its own point alone').toBe(1);
});

test('Shift and a click on a marker place no point: that press is the marker\'s', async ({ page }) => {
  await start(page);
  const pin = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  const head = await page.evaluate(i => MB.test.hitPoint(i), pin);
  await tool(page, 'line');
  await page.keyboard.down('Shift');
  await click(page, head);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => MB.edit.draw.state().pts.length), 'nothing of a line').toBe(0);
  // and a plain click on it places none either, as it always did
  await click(page, head);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => MB.edit.draw.state().pts.length)).toBe(0);
});

test('a tool chosen while the map is owed its double-click zoom takes that debt over', async ({ page }) => {
  await start(page);
  const zoom = (await view(page)).zoom;
  await page.evaluate(() => { MB.state.continueDrawing = false; });
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 420, y: 300 }); // finished, the tool handed back: the zoom is owed for a moment
  await count(page, 1);

  // the measuring tool, chosen inside that moment, wants the same zoom off for itself
  await tool(page, 'measure-distance');
  await page.waitForTimeout(500);
  await click(page, { x: 300, y: 500 });
  await dblclick(page, { x: 450, y: 520 });
  await count(page, 2);
  await still(page);
  expect((await view(page)).zoom, 'the double-click finished the measurement and left the map where it was').toBe(zoom);
  await page.evaluate(() => { MB.state.continueDrawing = true; });
});

test('a circle is caught by its edge as well as by its middle', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'circle', at: { x: 430, y: 300 }, radius: 800 });
  const edge = await page.evaluate(i => MB.test.hitPoint(i), id); // due east, on its edge
  const tip = page.locator('.mb-snap-tip');
  await tool(page, 'line');

  await click(page, { x: 250, y: 500 });
  await hover(page, { x: edge.x + 3, y: edge.y });
  await expect(tip, 'the edge of a circle catches, as every other edge does').toBeVisible();
  await click(page, { x: edge.x + 3, y: edge.y });
  await dblclick(page, { x: 250, y: 560 });
  await count(page, 2);
  const v = (await vertices(page, (await features(page))[1].id))[1];
  expect(near(v, edge, 2), 'and the point taken is the place on the edge').toBe(true);

  // its middle catches too, and says so
  const middle = await center(page, id);
  await click(page, { x: 250, y: 420 });
  await hover(page, { x: middle.x + 3, y: middle.y + 3 });
  await expect(tip).toHaveText('point');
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
  expect(near((await vertices(page, (await features(page))[1].id))[1], { x: 408, y: 254 }, 2), 'exactly where it was clicked').toBe(true);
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
  expect(near((await vertices(page, (await features(page))[1].id))[1], { x: 408, y: 254 }, 2), 'exactly where it was clicked').toBe(true);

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
  const dragTo = to => dragPoint(page, pin, to);

  // dropped 5 px short of the line's end: close enough for the magnet, were it on
  await dragTo({ x: corner.x + 5, y: corner.y + 5 });
  expect(near(await center(page, pin), { x: corner.x + 5, y: corner.y + 5 }, 3), 'the pin stands where it was let go').toBe(true);
  expect((await ring(page, pin))[0], 'not pulled onto the line end').not.toEqual(end);

  // ticked again while it is still the object being moved: the magnet is back
  await setSnapping(page, true);
  await dragTo({ x: corner.x - 5, y: corner.y - 5 });
  expect((await ring(page, pin))[0], 'pulled onto the line end').toEqual(end);
});

test('an undo elsewhere leaves the catch under the pointer where it was', async ({ page }) => {
  // An undo draws every object afresh, which takes the plugin's catch with it. The pointer has not moved and the
  // object it was resting on a catch of is still there, so the indicator has to come back without a pointer move -
  // and the click after it still land on that catch.
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 560, y: 250 });
  await dblclick(page, { x: 620, y: 250 });
  await count(page, 1);
  const line = (await features(page))[0];
  const end = (await vertices(page, line.id))[1];
  const endLL = line.latlngs[1];
  await tool(page, 'marker');
  await click(page, { x: 300, y: 400 }); // something else to undo
  await count(page, 2);

  await tool(page, 'line');
  await click(page, { x: 300, y: 250 }); // the first point of the next line
  await hover(page, { x: end.x + 6, y: end.y }); // the pointer resting 6 px from the first line's end
  const tip = page.locator('.mb-snap-tip');
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  await page.keyboard.press('Control+z'); // the marker goes; the line the pointer is on stays
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  await still(page);
  await expect(tip, 'the catch is still there, so the indicator is back without the pointer moving').toHaveText('line end');
  expect(await snapShowing(page), 'and really showing').toBe(true);

  // and the click lands on it
  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);
  const made = (await features(page)).find(f => f.id !== line.id);
  expect(made.latlngs[1], 'the point is the line end the indicator named').toEqual(endLL);
});

test('the object a catch was on being taken away takes the indicator with it', async ({ page }) => {
  // With nothing left on the map to catch, the plugin says nothing at all - no catch, and no word that the last one
  // is over - so the ring would stand over bare map until the pointer moved away. Whatever draws the objects afresh
  // takes the indicator down first, the way the setting does.
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 560, y: 250 });
  await dblclick(page, { x: 620, y: 250 });
  await count(page, 1);
  const line = (await features(page))[0];
  const end = (await vertices(page, line.id))[1];
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 250 }); // the first point of the next line
  await hover(page, { x: end.x + 6, y: end.y });
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  // the object it is on is taken off the map, with the tool still in hand and the pointer where it was
  await page.evaluate(id => MB.removeFeature(id), line.id);
  await still(page);
  expect(await snapShowing(page), 'the ring goes with the object it was on').toBe(false);
});

test('an undo that takes away the object under the pointer leaves nothing caught', async ({ page }) => {
  // The plugin marks its hint marker when it catches something and keeps that mark until the pointer moves again,
  // and a click takes the marker's point while it is there: with the caught object gone, the next click would land
  // on a point of an object that is no longer on the map, and nothing would have shown it.
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 560, y: 250 });
  await dblclick(page, { x: 620, y: 250 });
  await count(page, 1);
  const end = (await vertices(page, (await features(page))[0].id))[1];
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 250 }); // the first point of the next line
  await hover(page, { x: end.x + 10, y: end.y }); // the pointer resting 10 px from the first line's end, well inside the magnet
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  await page.keyboard.press('Control+z'); // the line it caught goes
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  await still(page);
  expect(await snapShowing(page), 'nothing is caught any more: the object it was on has gone').toBe(false);

  // the click that follows lands under the pointer, not on the point of an object that is gone
  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 1);
  const made = (await features(page))[0];
  expect(near((await vertices(page, made.id))[1], { x: end.x + 10, y: end.y }, 3), 'the point is where the pointer was, not on the line end that has gone').toBe(true);
});

test('undo and redo take the drawing back, never the editing settings: snapping stays off, its box stays unticked', async ({ page }) => {
  await start(page);
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const end = (await features(page))[0].latlngs[1];
  const box = page.locator('#setSnap');

  // unticked, then a second line drawn with the setting off
  await setSnapping(page, false);
  await click(page, { x: 300, y: 360 });
  await click(page, { x: 408, y: 254 });
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);

  // a step back: the line goes, the setting is the user's own and stays
  await page.locator('#undoBtn').click();
  await count(page, 1);
  expect(await page.evaluate(() => MB.state.snapping), 'the setting is still off after the undo').toBe(false);
  await expect(box, 'and the Settings box is still unticked').not.toBeChecked();
  await page.locator('#redoBtn').click();
  await count(page, 2);
  expect(await page.evaluate(() => MB.state.snapping), 'redo leaves it off too').toBe(false);
  await expect(box).not.toBeChecked();
  await page.locator('#undoBtn').click();
  await count(page, 1);

  // and the tool in hand is off the magnet too: the next line ignores the first line's end
  await click(page, { x: 520, y: 430 });
  await hover(page, { x: 404, y: 254 });
  await expect(page.locator('.mb-snap-tip'), 'nothing is caught after the undo').toBeHidden();
  await click(page, { x: 404, y: 254 });
  await dblclick(page, { x: 560, y: 490 });
  await count(page, 2);
  const made = (await features(page))[1];
  expect(made.latlngs[1], 'the point stays where it was put').not.toEqual(end);
  expect(near((await vertices(page, made.id))[1], { x: 404, y: 254 }, 2), 'exactly where it was clicked').toBe(true);
});

test('undo and redo leave the units and the coordinate format as the user last set them', async ({ page }) => {
  await start(page);
  // a measurement drawn in metric, so its label says what the units are
  await tool(page, 'measure-distance');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 500, y: 250 });
  await count(page, 1);
  const label = page.locator('.mb-measure-result').first();
  await expect(label, 'the label is in metric to begin with').toContainText(/km|\bm\b/);

  // the user switches to imperial and to degrees, minutes, seconds
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#unitsSeg2 button[data-units="imperial"]').click();
  await page.locator('#setCoordFormat').selectOption('dms');
  await page.waitForFunction(() => MB.state.units === 'imperial' && MB.state.coordFormat === 'dms');
  await expect(label, 'the label follows at once').toContainText(/mi|ft/);

  // another object drawn, then a step back
  await tool(page, 'marker');
  await click(page, { x: 380, y: 400 });
  await count(page, 2);
  await page.locator('#undoBtn').click();
  await count(page, 1);
  expect(await page.evaluate(() => [MB.state.units, MB.state.coordFormat]), 'the units are the ones chosen since').toEqual(['imperial', 'dms']);
  await expect(label, 'and the measurement still reads in them').toContainText(/mi|ft/);
  await expect(page.locator('#unitsSeg2 button[data-units="imperial"]'), 'the panel shows them too').toHaveClass(/active/);
  await expect(page.locator('#setCoordFormat')).toHaveValue('dms');

  // and a step forward
  await page.locator('#redoBtn').click();
  await count(page, 2);
  expect(await page.evaluate(() => [MB.state.units, MB.state.coordFormat])).toEqual(['imperial', 'dms']);

  // what is saved after the undo holds the user's own units, not the step's
  await page.locator('#undoBtn').click();
  await count(page, 1);
  const saved = await page.evaluate(() => MB.serializeProject().units);
  expect(saved, 'the project saved after an undo').toMatchObject({ system: 'imperial', coordinates: 'dms' });
});

test('a finger that drew a shape leaves no pointer behind: the setting toggled after it catches nothing', async ({ page }) => {
  // A finger's drawing fires the same pointer moves over the map as a mouse (MB.drawDrag), and the gesture swallows
  // what would otherwise say the pointer has left. With the lift remembered as a pointer resting there, the setting
  // changed afterwards would catch at the corner the finger let go on - with no finger anywhere near the map.
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 350 }, { x: 620, y: 470 }] });
  const corner = (await vertices(page, line))[0];
  await tool(page, 'rectangle');
  await touchDrag(page, { x: 300, y: 250 }, { x: corner.x - 4, y: corner.y - 4 }); // let go on the line's end
  await count(page, 2);
  await still(page);

  await setSnapping(page, false);
  await setSnapping(page, true);
  await still(page);
  expect(await snapShowing(page), 'nothing is caught: no finger is on the map').toBe(false);

});

test('a pen that drew a shape leaves no pointer behind either', async ({ page }) => {
  // A pen pressed against the glass is drawing, like a finger: its gesture fires the moves and the lift leaves
  // nothing resting anywhere. (Its own test: one gesture lets nothing near the map for a moment after it, so a
  // second gesture in the same case would be ignored.)
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 350 }, { x: 620, y: 470 }] });
  const corner = (await vertices(page, line))[0];
  await tool(page, 'rectangle');
  await touchDrag(page, { x: 300, y: 250 }, { x: corner.x - 6, y: corner.y - 6 }, 'pen'); // let go on the line's end
  await count(page, 2);
  await still(page);

  await setSnapping(page, false);
  await setSnapping(page, true);
  await still(page);
  expect(await snapShowing(page), 'a pen that drew leaves nothing resting on the map').toBe(false);
});

test('a tap leaves no pointer behind either: the setting toggled after it catches nothing', async ({ page }) => {
  // The browser hands the page a mouse's own move and press once a touch is over, and those carry no pointer type
  // at all: only the touch before them and the click after them say a finger made it. (Its own test: a gesture lets
  // nothing near the map for a moment after it, so a tap right behind one would never reach it.)
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 350 }, { x: 620, y: 470 }] });
  const corner = (await vertices(page, line))[0];
  await tool(page, 'marker');
  await tap(page, { x: corner.x - 4, y: corner.y - 4 }); // a marker tapped onto the line's end
  await count(page, 2);
  const pin = (await features(page)).find(f => f.type === 'marker');
  expect(near(await center(page, pin.id), corner, 2), 'the marker caught the line end the finger tapped on').toBe(true);

  await still(page);
  await setSnapping(page, false);
  await setSnapping(page, true);
  await still(page);
  expect(await snapShowing(page), 'and nothing is caught where the finger was: no pointer rests on the map').toBe(false);
});

test('a pen hovering over a catch is a pointer like a mouse', async ({ page }) => {
  // A pen reports where it is while it touches nothing, over and over: taken for a finger, it would leave nothing
  // remembered and the indicator would never come back after the setting was changed from the keyboard.
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 300 }, { x: 600, y: 300 }] });
  const end = (await vertices(page, line))[0];
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });

  // the pen moved onto the line's end, twice, as a hovering pen does while it rests there
  await penHover(page, { x: end.x + 4, y: end.y });
  await penHover(page, { x: end.x + 4, y: end.y });
  const tip = page.locator('.mb-snap-tip');
  await expect(tip, 'the indicator says what the pen is over').toHaveText('line end');

  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'and it is back, with the pen still hovering where it was').toHaveText('line end');
  expect(await snapShowing(page), 'really showing').toBe(true);
});

test('a finger put down takes away what a mouse left resting on the map', async ({ page }) => {
  // Two ways of pointing at once: whoever has put a finger on the glass is not working where the mouse was left,
  // so the setting changed after that must not catch at the mouse's old place.
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 300 }, { x: 600, y: 300 }] });
  const end = (await vertices(page, line))[0];
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await hover(page, { x: end.x + 4, y: end.y }); // the mouse resting on the line's end
  const tip = page.locator('.mb-snap-tip');
  await expect(tip).toHaveText('line end');

  await fingerDown(page, { x: 320, y: 430 }); // and a finger put down well away from it
  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await still(page);
  expect(await snapShowing(page), 'nothing is caught at the place the mouse was left').toBe(false);
});

// Chaining shapes from a shared point: a shape finished on another object's catch, with "Keep drawing tool active"
// on, leaves the plugin holding that catch as the one it last announced - and it keeps that memory through the
// disable and enable it does to re-arm the tool. The indicator has to come back on the next move, or the click after
// it lands on a catch nothing showed (js/geometry.js, MB.snap.forget).
test('a shape finished on a catch and the tool kept active: the indicator is back on the next move', async ({ page }) => {
  await start(page); // snapping and "Keep drawing tool active" are both on, as a new project has them
  const tip = page.locator('.mb-snap-tip');
  let n = 0;

  // each tool gets its own band of the map, clear of the shapes drawn before it
  for (const shape of ['line', 'polygon', 'rectangle', 'circle', 'marker']) {
    const y = 180 + n * 70;
    n += 1;
    const target = await addFeature(page, { type: 'line', points: [{ x: 620, y }, { x: 680, y }] });
    const end = (await vertices(page, target))[0]; // the end the shapes below are finished on
    const was = (await features(page)).length;

    await tool(page, shape);
    if (shape === 'line') { await click(page, { x: 300, y }); await dblclick(page, { x: end.x, y: end.y }); }
    else if (shape === 'polygon') { await click(page, { x: 300, y }); await click(page, { x: 340, y: y + 30 }); await dblclick(page, { x: end.x, y: end.y }); }
    else if (shape === 'rectangle' || shape === 'circle') { await click(page, { x: 300, y }); await click(page, { x: end.x, y: end.y }); }
    else { await click(page, { x: end.x, y: end.y }); }
    await count(page, was + 1);
    expect(await current(page), shape + ': the tool is still in hand').toBe(shape);

    // the pointer moved by a pixel, still on the catch: the plugin looks again, and what it finds must be shown.
    // The indicator's own element stays in the map, see-through, once it has been up, so what is asked here is
    // whether it is really showing and not merely there.
    await hover(page, { x: end.x + 1, y: end.y });
    await expect(tip, shape + ': the indicator says what is under the pointer').toHaveText(/line end|vertex|point/);
    await expect(tip, shape + ': and it is really showing it').not.toHaveCSS('opacity', '0');

    await tool(page, 'select'); // whatever was begun in this round is dropped before the next
    await page.keyboard.press('Escape');
  }

  // and the click that follows such a finish lands on the catch the indicator names
  const y = 180 + n * 70;
  const target = await addFeature(page, { type: 'line', points: [{ x: 620, y }, { x: 680, y }] });
  const end = (await vertices(page, target))[0];
  const endLL = (await features(page)).find(f => f.id === target).latlngs[0];
  const was = (await features(page)).length;
  await tool(page, 'line');
  await click(page, { x: 300, y });
  await dblclick(page, { x: end.x, y: end.y });
  await count(page, was + 1);
  await hover(page, { x: end.x + 1, y: end.y });
  await expect(tip, 'the indicator is on the line end').toHaveText('line end');
  await expect(tip, 'and showing').not.toHaveCSS('opacity', '0');
  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: y + 40 });
  await count(page, was + 2);
  const made = (await features(page))[was + 1];
  expect(made.latlngs[0], 'the next line starts on the line end the indicator named').toEqual(endLL);
});

// The setting changed from the keyboard with the pointer resting where it is: the plugin looks for a catch only
// when the pointer moves, so the app tells the map where the pointer is. What has to hold after any such toggle: a
// click lands where the indicator says, or under the pointer when there is no indicator, and the toggle itself
// draws, arms and moves nothing.
test('ticked again from the keyboard with the pointer still on the catch, the indicator comes back and the click lands on it', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click(); // opened first: nothing moves the pointer after the hover below
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const end = (await features(page))[0].latlngs[1];
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 360 }); // the next line's first point
  await hover(page, { x: 406, y: 252 }); // and the pointer left resting on the first line's end
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  // off and on again with Space, the pointer never moving
  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await expect(tip, 'off: the indicator goes').toBeHidden();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'on again: it is back, with the pointer where it was').toHaveText('line end');

  // and the click that follows lands on the catch it is showing
  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);
  const made = (await features(page))[1];
  expect(made.latlngs[1], 'the point is the line end the indicator named').toEqual(end);
});

test('ticked again with the Circle tool armed: nothing is caught at the center of the map and the center lands under the pointer', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click(); // opened first: nothing moves the pointer after the hover below
  // a line end at the middle of the map, which is where a circle being re-armed puts its own point
  const size = await page.locator('#map').boundingBox();
  const mid = { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
  await tool(page, 'line');
  await click(page, { x: mid.x - 120, y: mid.y - 60 });
  await dblclick(page, mid);
  await count(page, 1);
  const tip = page.locator('.mb-snap-tip');
  const coords = page.locator('.mb-status .coords');

  await tool(page, 'circle');
  await hover(page, { x: 300, y: 250 }); // the pointer well away from the middle, with nothing to catch there
  await expect(tip).toBeHidden();
  const reading = await coords.textContent();

  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'nothing is caught where the pointer is not').toBeHidden();
  expect(await coords.textContent(), 'and the readout still says where the pointer is').toBe(reading);

  // the click that follows places the circle's center under the pointer
  await page.mouse.down();
  await page.mouse.up();
  await click(page, { x: 360, y: 250 }); // the radius
  await count(page, 2);
  const made = (await features(page))[1];
  expect(made.type).toBe('circle');
  expect(near(await center(page, made.id), { x: 300, y: 250 }, 3), 'the center is where the pointer was').toBe(true);
});

test('ticked again after the map moved under a still pointer: the click lands under the pointer', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 360 }); // the next line's first point
  await hover(page, { x: 406, y: 252 }); // resting on the first line's end
  await expect(tip).toHaveText('line end');
  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);

  // the map moves while the pointer stays where it is: the line end is no longer under it
  const v = await view(page);
  await page.evaluate(([lat, lng, z]) => MB.test.setView(lat, lng, z), [v.lat, v.lng + 0.01, v.zoom]);
  await still(page);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'there is nothing under the pointer to catch any more').toBeHidden();

  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);
  const made = (await features(page))[1];
  expect(near((await vertices(page, made.id))[1], { x: 406, y: 252 }, 3), 'the point is under the pointer, not where the line end used to be').toBe(true);
});

test('ticked again after the map was dragged: the catch under the pointer is the one on the map now', async ({ page }) => {
  // The map dragged by hand leaves the drawing surface shifted under the map's own box, so a point in the map's
  // pixels and the same point in the drawing's own pixels are no longer the same two numbers - which the move fired
  // for the pointer has to get right, or it is fired a whole drag away from where the pointer is.
  await start(page);
  const target = await addFeature(page, { type: 'line', points: [{ x: 560, y: 300 }, { x: 620, y: 300 }] });
  await drag(page, { x: 300, y: 430 }, { x: 180, y: 380 }); // the map pulled 120 px west and 50 px north
  await still(page);
  const end = (await vertices(page, target))[0]; // where that line's end is now
  const endLL = (await features(page)).find(f => f.id === target).latlngs[0];

  await page.locator('.tabs button[data-tab="settings"]').click();
  await tool(page, 'line');
  await click(page, { x: 300, y: 430 }); // the next line's first point
  await hover(page, { x: end.x + 6, y: end.y - 2 }); // and the pointer resting 6 px from the line's end
  const tip = page.locator('.mb-snap-tip');
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  // off and on again from the keyboard, the pointer never moving
  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'the catch under the pointer is announced again').toHaveText('line end');
  await expect(tip).not.toHaveCSS('opacity', '0');

  // and the click lands on it, not a drag away
  await page.mouse.down();
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 470 });
  await count(page, 2);
  const made = (await features(page))[1];
  expect(made.latlngs[1], 'the point is the line end the indicator named, not a drag away from it').toEqual(endLL);
});

test('toggling the setting with no tool armed draws nothing, arms nothing and moves nothing', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  await tool(page, 'select'); // nothing of the drawing plugin's is armed now
  await hover(page, { x: 406, y: 252 }); // the pointer resting on the line's end all the same
  const coords = page.locator('.mb-status .coords');
  const reading = await coords.textContent();

  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);

  await expect(page.locator('.mb-snap-tip'), 'no indicator: there is no tool to catch anything').toBeHidden();
  expect(await coords.textContent(), 'the readout is left as it was').toBe(reading);
  expect(await current(page), 'and no tool was armed by the toggle').toBe('select');
  await count(page, 1);
});

test('the setting toggled with the pointer away from the map catches nothing where it last was', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click();
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 360 }); // the next line's first point
  await hover(page, { x: 406, y: 252 }); // the pointer on the first line's end
  await expect(tip).toHaveText('line end');
  await page.mouse.move(5, 5); // and then off the map altogether, onto the bar above it

  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await expect(tip, 'off: the indicator goes').toBeHidden();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === true);
  await expect(tip, 'on again: nothing is caught, the pointer being nowhere on the map').toBeHidden();
});

test('a circle being drawn keeps the center it was given when a setting is changed', async ({ page }) => {
  // Every setting change refreshes the draw tools, and the plugin re-arms an armed circle when it reads its own
  // circle options as changed - which throws away a center already placed.
  await start(page);
  await tool(page, 'circle');
  await click(page, { x: 300, y: 250 }); // the center
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setContinue').click(); // "Keep drawing tool active", which refreshes the tools
  await page.waitForFunction(() => MB.state.continueDrawing === false);
  await click(page, { x: 360, y: 250 }); // the radius, 60 px out
  await count(page, 1);
  const made = (await features(page))[0];
  expect(made.type, 'the circle was drawn').toBe('circle');
  expect(near(await center(page, made.id), { x: 300, y: 250 }, 3), 'around the center it was given first').toBe(true);
});

test('unticked from the keyboard with the pointer resting on a catch, the click that follows lands where the pointer is', async ({ page }) => {
  await start(page);
  await page.locator('.tabs button[data-tab="settings"]').click(); // the panel is opened first: nothing moves the pointer after the hover below
  await tool(page, 'line');
  await click(page, { x: 300, y: 250 });
  await dblclick(page, { x: 400, y: 250 });
  await count(page, 1);
  const end = (await features(page))[0].latlngs[1];
  const tip = page.locator('.mb-snap-tip');

  await click(page, { x: 300, y: 360 }); // the next line's first point
  await hover(page, { x: 406, y: 252 }); // and the pointer left resting on the first line's end
  await expect(tip, 'the indicator says what it caught').toHaveText('line end');

  // the box reached with the keyboard and pressed with Space: no pointer move follows it
  await page.locator('#setSnap').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => MB.state.snapping === false);
  await expect(tip, 'the indicator goes').toBeHidden();
  await page.mouse.down(); // the click that follows, with the pointer still where it was
  await page.mouse.up();
  await dblclick(page, { x: 320, y: 420 });
  await count(page, 2);

  const made = (await features(page))[1];
  expect(made.latlngs[1], 'the point is not the line end the pointer was resting on').not.toEqual(end);
  expect(near((await vertices(page, made.id))[1], { x: 406, y: 252 }, 2), 'it is where the pointer was').toBe(true);
});

test('the Move tool snaps at the same distance as drawing: a pin let go 17 px from a line end stays there', async ({ page }) => {
  await start(page); // snapping on, as a new project has it
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 250 }, { x: 560, y: 330 }] });
  const pin = await addFeature(page, { type: 'marker', at: { x: 330, y: 430 } });
  await tool(page, 'move');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), pin));
  expect(await selected(page)).toMatchObject({ id: pin, type: 'marker' });

  const corner = (await vertices(page, line))[1];
  const end = (await ring(page, line))[1];

  // 17 px away: farther than the app's own tolerance (15 px, as drawing and vertex edits snap at), nearer than the
  // drawing plugin's wider default
  await dragPoint(page, pin, { x: corner.x + 17, y: corner.y });
  expect((await ring(page, pin))[0], 'too far for the magnet').not.toEqual(end);
  expect(near(await center(page, pin), { x: corner.x + 17, y: corner.y }, 3), 'the pin stands where it was let go').toBe(true);

  // and 8 px away it does catch, so the magnet really is on
  await dragPoint(page, pin, { x: corner.x + 8, y: corner.y });
  expect((await ring(page, pin))[0], 'pulled onto the line end').toEqual(end);
});

test('a marker picked with the Select tool follows the setting unticked while it is selected', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 250 }, { x: 560, y: 330 }] });
  const pin = await addFeature(page, { type: 'marker', at: { x: 330, y: 430 } });
  // the Select tool, so the pin is in edit mode - not the Move tool's whole-object drag
  await tool(page, 'select');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), pin));
  expect(await selected(page)).toMatchObject({ id: pin, type: 'marker' });
  await setSnapping(page, false);
  expect(await selected(page), 'it is still the selected object').toMatchObject({ id: pin });

  const corner = (await vertices(page, line))[1];
  const end = (await ring(page, line))[1];
  await dragPoint(page, pin, { x: corner.x + 5, y: corner.y + 5 });
  expect((await ring(page, pin))[0], 'not pulled onto the line end').not.toEqual(end);
  expect(near(await center(page, pin), { x: corner.x + 5, y: corner.y + 5 }, 3), 'the pin stands where it was let go').toBe(true);

  // ticked again with the pin still selected: the magnet is back
  await setSnapping(page, true);
  await dragPoint(page, pin, { x: corner.x - 5, y: corner.y - 5 });
  expect((await ring(page, pin))[0], 'pulled onto the line end').toEqual(end);
});

test('a text held by the Move tool follows the setting too, and its box keeps the words', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 540, y: 250 }, { x: 600, y: 330 }] });
  const label = await addFeature(page, { type: 'text', at: { x: 330, y: 430 }, text: 'Site' });
  await tool(page, 'move');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), label));
  expect(await selected(page)).toMatchObject({ id: label, type: 'text' });
  await setSnapping(page, false);
  expect(await selected(page), 'the text is still the object being moved').toMatchObject({ id: label });

  const corner = (await vertices(page, line))[1];
  const end = (await ring(page, line))[1];
  await dragPoint(page, label, { x: corner.x + 5, y: corner.y + 5 });
  expect((await ring(page, label))[0], 'not pulled onto the line end').not.toEqual(end);
  expect(near(await center(page, label), { x: corner.x + 5, y: corner.y + 5 }, 3), 'it sits where it was let go').toBe(true);
  expect((await features(page)).find(f => f.id === label).text, 'and it still says what it said').toBe('Site');

  // ticked again while it is still held: the magnet is back
  await setSnapping(page, true);
  await dragPoint(page, label, { x: corner.x - 5, y: corner.y - 5 });
  expect((await ring(page, label))[0], 'pulled onto the line end').toEqual(end);
});

test('a circle\'s edge handle stops catching the moment the setting is unticked', async ({ page }) => {
  await start(page);
  const circle = await addFeature(page, { type: 'circle', at: { x: 400, y: 300 }, radius: 300 }); // its edge 41 px out
  // two lines, each hanging below a vertex 13 px from where a drag below lets the handle go - and 6 px farther out
  // from the middle of the circle than the drop itself, so a catch shows in the radius
  await addFeature(page, { type: 'line', points: [{ x: 505, y: 312 }, { x: 505, y: 470 }] });
  await addFeature(page, { type: 'line', points: [{ x: 545, y: 312 }, { x: 545, y: 470 }] });
  await tool(page, 'select');
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), circle));
  expect(await selected(page)).toMatchObject({ id: circle, type: 'circle' });
  await setSnapping(page, false);

  // the handle sits on the circle's edge, due east: how far out it is, in pixels, is the circle's radius
  const pxRadius = async () => { const o = await page.evaluate(i => ({ c: MB.test.center(i), e: MB.test.hitPoint(i) }), circle); return o.e.x - o.c.x; };
  const dragHandle = async to => {
    const was = await steps(page);
    await drag(page, await page.evaluate(i => MB.test.hitPoint(i), circle), to);
    await page.waitForFunction(n => MB.history.undo.length === n, was + 1);
  };

  await dragHandle({ x: 500, y: 300 });
  expect(Math.abs(await pxRadius() - 100), 'the edge is where the handle was let go').toBeLessThanOrEqual(3);

  // ticked again with the circle still selected: the handle catches the next line's vertex, and the edge goes out to
  // it (140 px to the drop, a little over 145 to the vertex)
  await setSnapping(page, true);
  await dragHandle({ x: 540, y: 300 });
  expect(await pxRadius(), 'out to the vertex it caught').toBeGreaterThan(143);
});

test('a finger drags out a rectangle with the setting off, and its corner lands under the finger', async ({ page }) => {
  await start(page);
  await setSnapping(page, false);
  await tool(page, 'rectangle');
  // an object added with the tool already armed, as drawing one is: that is what refreshes the draw tools
  const line = await addFeature(page, { type: 'line', points: [{ x: 500, y: 350 }, { x: 620, y: 470 }] });
  const corner = (await vertices(page, line))[0];
  const end = (await ring(page, line))[0];

  await touchDrag(page, { x: 300, y: 250 }, { x: corner.x - 4, y: corner.y - 4 });
  await count(page, 2);
  const made = (await features(page)).find(f => f.type === 'rectangle');
  expect(await ring(page, made.id), 'no corner was pulled onto the line end').not.toContainEqual(end);
  const corners = await vertices(page, made.id);
  expect(corners.some(c => near(c, { x: corner.x - 4, y: corner.y - 4 }, 3)), 'a corner is where the finger was lifted').toBe(true);

  // And with the setting on, the same gesture does catch a line end - the one at the other end of the line, because
  // the rectangle just drawn has a corner exactly where that finger was lifted: a catch there cannot be told from no
  // catch at all. (The gesture's own lift swallows the clicks right after it: the next one waits for that to be
  // over.)
  await page.waitForFunction(() => Date.now() > MB.drawDrag.swallow);
  await setSnapping(page, true);
  const far = (await vertices(page, line))[1];
  const farEnd = (await ring(page, line))[1];
  await touchDrag(page, { x: 300, y: 250 }, { x: far.x - 4, y: far.y - 4 });
  await count(page, 3);
  const caught = (await features(page)).filter(f => f.type === 'rectangle')[1];
  expect(await ring(page, caught.id), 'a corner is the line end it caught').toContainEqual(farEnd);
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

// "Keep drawing tool active", changed with a tool already armed: the toolbar and what the next click draws have to
// agree. (The drawing plugin keeps its own copy of the setting from when the tool was armed.)
async function setContinue(page, on) {
  await page.locator('.tabs button[data-tab="settings"]').click();
  const box = page.locator('#setContinue');
  if (on) await box.check(); else await box.uncheck();
  await page.waitForFunction(v => MB.state.continueDrawing === v, on);
}

test('"Keep drawing tool active" unticked while a tool is armed stops the drawing with that tool', async ({ page }) => {
  await start(page); // the setting is on, as a new project has it
  await tool(page, 'line');
  await setContinue(page, false);

  // one line, finished: the tool goes and Select comes, as the setting now says
  await click(page, { x: 300, y: 250 });
  await click(page, { x: 400, y: 300 });
  await dblclick(page, { x: 500, y: 250 });
  await count(page, 1);
  await page.waitForFunction(() => MB.tools.current === 'select');

  // and the clicks that follow draw nothing at all
  await click(page, { x: 320, y: 420 });
  await click(page, { x: 420, y: 440 });
  await dblclick(page, { x: 520, y: 420 });
  await count(page, 1);
  expect(await page.evaluate(() => MB.tools.current), 'the toolbar and the map agree').toBe('select');
});

test('"Keep drawing tool active" ticked while a tool is armed keeps drawing with it', async ({ page }) => {
  await start(page);
  await setContinue(page, false);
  await tool(page, 'marker');
  await setContinue(page, true); // ticked with the tool already armed

  await click(page, { x: 300, y: 250 });
  await count(page, 1);
  expect(await page.evaluate(() => MB.tools.current), 'the tool stays in hand').toBe('marker');
  // and it really is armed: the next click places another marker
  await click(page, { x: 380, y: 300 });
  await count(page, 2);
  expect((await features(page)).map(f => f.type)).toEqual(['marker', 'marker']);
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
