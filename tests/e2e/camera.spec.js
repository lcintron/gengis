// Turning and tilting the map: the gestures that move the camera, and everything that must still land on the right
// piece of ground once it has moved.
//
// This is step 1 of the camera work - the facade and the gestures. The compass and tilt buttons, the keys that put
// the map back, the camera in a saved project, the grids and the angles of live craft come in the steps after it,
// and the cases for those are not here yet. Every question goes to the map through MB.test, so no case names the
// map library.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, rightClick, drag, addFeature, steps, still, view } = require('./support/app');

guard(test);

const camera = page => page.evaluate(() => MB.test.camera());
const setCamera = (page, bearing, pitch) => page.evaluate(c => MB.test.setCamera(c.bearing, c.pitch), { bearing, pitch });
const pickAt = (page, p) => page.evaluate(q => MB.test.pickAt(q.x, q.y), p);
const hitPoint = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);

// A drag with the right button held, which is the other way to turn the map.
async function rightDrag(page, from, to) {
  const a = await at(page, from), b = await at(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up({ button: 'right' });
}

test('Ctrl and drag turns and tilts the map; the same drag on its own pans it', async ({ page }) => {
  await start(page);
  const home = await view(page);
  await drag(page, { x: 480, y: 360 }, { x: 600, y: 260 }, { modifiers: ['Control'] });
  await still(page);
  const turned = await camera(page);
  expect(turned.bearing, 'dragged sideways with Ctrl: the map turned').not.toBe(0);
  expect(turned.pitch, 'and dragged upwards with Ctrl: it tilted').toBeGreaterThan(0);

  await setCamera(page, 0, 0);
  await still(page);
  await drag(page, { x: 480, y: 360 }, { x: 600, y: 260 });
  await still(page);
  expect(await camera(page), 'the same drag without Ctrl only pans').toEqual({ bearing: 0, pitch: 0 });
  const panned = await view(page);
  expect(Math.abs(panned.lat - home.lat) > 1e-6 || Math.abs(panned.lng - home.lng) > 1e-6).toBe(true);
});

test('the right button turns the map, and the press that turned it opens no menu', async ({ page }) => {
  await start(page);
  await rightDrag(page, { x: 480, y: 360 }, { x: 620, y: 360 });
  await still(page);
  expect((await camera(page)).bearing, 'a right-drag sideways turns it').not.toBe(0);
  expect(await page.evaluate(() => MB.test.cameraDragged()), 'and the map knows the press moved the camera').toBe(true);
  await expect(page.locator('.mb-ctx'), 'no menu where the drag ended').toHaveCount(0);

  // a right-click that stands still is still a right-click
  await rightClick(page, { x: 480, y: 360 });
  await expect(page.locator('.mb-ctx'), 'the map\'s own menu').toHaveCount(1);
  expect(await page.evaluate(() => MB.test.cameraDragged()), 'nothing was dragged').toBe(false);
});

test('a right-click with an unsteady hand is still a right-click', async ({ page }) => {
  await start(page);
  // three pixels of hand movement: the map must not turn, and the menu must open
  const a = await at(page, { x: 480, y: 360 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(a.x + 3, a.y + 2, { steps: 3 });
  await page.mouse.up({ button: 'right' });
  await still(page);
  expect(await camera(page), 'the map did not move').toEqual({ bearing: 0, pitch: 0 });
  await expect(page.locator('.mb-ctx'), 'and the menu opened').toHaveCount(1);
  await page.keyboard.press('Escape');

  // and Ctrl and a click with the same unsteady hand selects rather than turning
  const shape = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  const p = await at(page, { x: 490, y: 350 });
  await page.keyboard.down('Control');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 3, p.y + 2, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Control');
  await still(page);
  expect(await camera(page), 'the camera is where it was').toEqual({ bearing: 0, pitch: 0 });
  expect(await page.evaluate(() => (MB.selected ? MB.selected.mb.id : null)), 'and the click picked the shape').toBe(shape);
});

test('a right-drag that starts on a pin turns the map and opens no menu either', async ({ page }) => {
  await start(page);
  const pin = await addFeature(page, { type: 'marker', name: 'Depot', at: { x: 480, y: 360 } });
  await still(page);
  const on = await hitPoint(page, pin);

  await rightDrag(page, on, { x: on.x + 140, y: on.y });
  await still(page);
  expect((await camera(page)).bearing, 'the map turned').not.toBe(0);
  await expect(page.locator('.mb-ctx'), 'and the pin opened no menu at the end of it').toHaveCount(0);

  // and a right-click that stands still on it still opens its menu
  await rightClick(page, on);
  await expect(page.locator('.mb-ctx'), 'the object\'s own menu').toHaveCount(1);
  await page.keyboard.press('Escape');
});

test('the map can be turned by the keyboard, and never rolled past level', async ({ page }) => {
  await start(page);
  await page.locator('#map').click({ position: { x: 480, y: 360 } });
  await page.keyboard.press('Shift+ArrowLeft');
  await still(page);
  const turned = await camera(page);
  expect(turned.bearing, 'Shift and an arrow turns it').not.toBe(0);
  expect(turned.pitch, 'and does not tilt it').toBe(0);
  await page.keyboard.press('Shift+ArrowUp');
  await still(page);
  expect((await camera(page)).pitch, 'Shift and up tilts it').toBeGreaterThan(0);
});

test('the map is never tilted past the horizon', async ({ page }) => {
  await start(page);
  await setCamera(page, 0, 85);
  await still(page);
  expect((await camera(page)).pitch, 'as far as the camera work allows, and no further').toBe(60);
  await setCamera(page, 0, -20);
  await still(page);
  expect((await camera(page)).pitch, 'and never below flat').toBe(0);
});

test('the bearing reaches the page, for everything drawn on the ground to turn back by', async ({ page }) => {
  await start(page);
  expect(await page.evaluate(() => MB.test.shownBearing()), 'north-up').toBe('0deg');
  await setCamera(page, 73, 0);
  await still(page);
  expect(await page.evaluate(() => MB.test.shownBearing())).toBe('73deg');
  // and the rule that uses it is in the page's own stylesheet
  const turned = await page.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'mb-ground-angle';
    document.getElementById('map').appendChild(el);
    const r = getComputedStyle(el).rotate;
    el.remove();
    return r;
  });
  expect(turned, 'something on the ground turns back by as much as the map turned').toBe('-73deg');
});

test('the grid keeps its figures at every bearing', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.grids.setSystem('latlon'));
  await still(page);
  const northUp = await page.evaluate(() => MB.test.gridLabels());
  expect(northUp.length, 'north-up the grid is labeled').toBeGreaterThan(2);
  expect(northUp.some(l => l.cls === 'v'), 'along the bottom').toBe(true);
  expect(northUp.some(l => l.cls === 'h'), 'and up the left').toBe(true);

  // turned a quarter of the way round, the meridians run across the screen and the parallels down it: a grid
  // labeled by the kind of line rather than by the rail it crosses loses every figure here
  await setCamera(page, 90, 0);
  await still(page);
  const turned = await page.evaluate(() => MB.test.gridLabels());
  expect(turned.length, 'turned 90 degrees it is still labeled').toBeGreaterThan(2);
  expect(turned.some(l => l.cls === 'v'), 'along the bottom').toBe(true);
  expect(turned.some(l => l.cls === 'h'), 'and up the left').toBe(true);

  await setCamera(page, 40, 45);
  await still(page);
  expect((await page.evaluate(() => MB.test.gridLabels())).length, 'turned and tilted too').toBeGreaterThan(2);
  await page.evaluate(() => MB.grids.setSystem('none'));
});

test('what the map asks to load never runs to the horizon', async ({ page }) => {
  await start(page);
  const flat = await page.evaluate(() => { const b = MB.test.viewBox(); return b; });
  await setCamera(page, 0, 60);
  await still(page);
  const tilted = await page.evaluate(() => MB.test.viewBox());
  expect(tilted.view.north, 'tilted, the box around what is on screen runs far away').toBeGreaterThan(flat.view.north);
  expect(tilted.load.north, 'but what is loaded is held to a few screens of ground').toBeLessThan(tilted.view.north);
  expect(tilted.load.north, 'and still covers more than the flat view did').toBeGreaterThan(flat.load.north);
  expect(tilted.load.south).toBeLessThan(flat.load.south + 1e-9);
});

test('a click picks the object under the pointer on a turned and tilted map', async ({ page }) => {
  await start(page);
  const area = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  await setCamera(page, 73, 40);
  await still(page);
  const p = await hitPoint(page, area);
  expect(p, 'the map says where the shape is drawn now').toBeTruthy();
  expect(await pickAt(page, p), 'and a click there picks it').toBe(area);
  await click(page, p);
  expect(await page.evaluate(() => (MB.selected ? MB.selected.mb.id : null)), 'the click selects it').toBe(area);
});

test('the plane of the ground is the screen itself while the map is flat, at any bearing', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 0);
  await still(page);
  const flat = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(flat.plane.x - flat.screen.x), 'turned but flat: the same pixel').toBeLessThan(1);
  expect(Math.abs(flat.plane.y - flat.screen.y)).toBeLessThan(1);

  await setCamera(page, 73, 40);
  await still(page);
  const tilted = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(tilted.plane.y - tilted.screen.y), 'tilted: the screen moves and the plane does not').toBeGreaterThan(1);
  expect(Math.abs(tilted.plane.x - flat.plane.x), 'the plane is the same ground as before the tilt').toBeLessThan(2);
});

test('Ctrl and drag on an object turns the map and leaves the object where it is', async ({ page }) => {
  await start(page);
  const area = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  const before = await page.evaluate(() => MB.serializeProject().features[0].latlngs);
  const was = await steps(page);
  await drag(page, { x: 490, y: 350 }, { x: 600, y: 350 }, { modifiers: ['Control'] });
  await still(page);
  expect((await camera(page)).bearing, 'the camera turned').not.toBe(0);
  expect(await page.evaluate(() => MB.serializeProject().features[0].latlngs), 'and the shape did not move').toEqual(before);
  expect(await steps(page), 'nothing was done to undo').toBe(was);
});

test('undoing a change leaves the camera where the user put it', async ({ page }) => {
  await start(page);
  await addFeature(page, { type: 'line', name: 'Route', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }] });
  await setCamera(page, 73, 40);
  await still(page);
  await page.evaluate(() => MB.undo());
  await still(page);
  expect(await camera(page), 'the view is not part of what undo puts back').toEqual({ bearing: 73, pitch: 40 });
});

test('a turned map still pans, zooms and comes back to north when it is put back', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 40);
  await still(page);
  const before = await view(page);
  await drag(page, { x: 480, y: 360 }, { x: 560, y: 300 });
  await still(page);
  const panned = await view(page);
  expect(Math.abs(panned.lat - before.lat) > 1e-6 || Math.abs(panned.lng - before.lng) > 1e-6, 'a plain drag still pans').toBe(true);
  expect(await camera(page), 'and leaves the camera as it was').toEqual({ bearing: 73, pitch: 40 });

  await setCamera(page, 0, 0);
  await still(page);
  expect(await camera(page), 'put back to north and flat').toEqual({ bearing: 0, pitch: 0 });
  const back = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(back.plane.x - 520), 'and a pixel is that pixel again').toBeLessThan(1);
  expect(Math.abs(back.screen.y - 330)).toBeLessThan(1);
});

/* ---------- putting it back, and keeping it ---------- */

test('the compass is there only while the map is turned, and a click on it faces north', async ({ page }) => {
  await start(page);
  const compass = page.locator('.mb-compass-ctl');
  await expect(compass, 'north-up and flat, there is nothing to put back').toBeHidden();

  await setCamera(page, 73, 40);
  await still(page);
  await expect(compass, 'turned, it offers the way back').toBeVisible();
  await expect(compass.locator('a'), 'and says what it will do').toHaveAttribute('title', /Face north and flat/);
  // the needle is turned by the map's own bearing, the other way round
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.mb-compass-needle')).rotate)).toBe('-73deg');

  await compass.locator('a').click();
  await expect.poll(() => camera(page), { message: 'the map eases back to north and flat' }).toEqual({ bearing: 0, pitch: 0 });
  await expect(compass, 'and the compass goes with the turn it undid').toBeHidden();
});

test('Shift+N and the project menu put the map back to north and flat', async ({ page }) => {
  await start(page);
  await setCamera(page, 120, 50);
  await still(page);
  await page.locator('#map').click({ position: { x: 480, y: 360 } });
  await page.keyboard.press('Shift+N');
  await expect.poll(() => camera(page), { message: 'Shift+N' }).toEqual({ bearing: 0, pitch: 0 });

  await setCamera(page, -40, 20);
  await still(page);
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="north"]').click();
  await expect.poll(() => camera(page), { message: 'and the menu entry' }).toEqual({ bearing: 0, pitch: 0 });
});

test('a turned view is saved with the project and comes back with it; a flat one writes nothing', async ({ page }) => {
  await start(page);
  expect(await page.evaluate(() => MB.serializeProject().view), 'a flat north-up project says nothing of the camera')
    .toEqual({ lat: expect.any(Number), lng: expect.any(Number), zoom: 14 });

  await setCamera(page, 73.26, 40);
  await still(page);
  const saved = await page.evaluate(() => MB.serializeProject());
  expect(saved.view.bearing, 'turned, the camera comes with the view').toBeCloseTo(73.3, 1);
  expect(saved.view.pitch).toBeCloseTo(40, 1);

  // somewhere else entirely, and then the project opened again
  await setCamera(page, 0, 0);
  await page.evaluate(() => MB.test.setView(10, 20, 10));
  await still(page);
  await page.evaluate(p => MB.loadProject(p), saved);
  await still(page);
  expect(await camera(page), 'the map is looking the way it was saved').toEqual({ bearing: 73.3, pitch: 40 });
  expect((await view(page)).zoom).toBe(14);

  // and a project saved flat opens flat, however the map was turned before it
  const flat = await page.evaluate(() => { MB.test.setCamera(0, 0); return MB.serializeProject(); });
  await setCamera(page, 90, 30);
  await still(page);
  await page.evaluate(p => MB.loadProject(p), flat);
  await still(page);
  expect(await camera(page), 'a project with no camera in it is a flat north-up one').toEqual({ bearing: 0, pitch: 0 });
});
