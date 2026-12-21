// The map itself and what is drawn over it, in a real browser: panning and zooming, the zoom buttons, the readouts
// in the corners (coordinates, zoom, scale bar, clock), the lat/long and MGRS grids, the isogonic lines and the
// declination at a point, place names, my location, and presenter mode. (Run with: npm run e2e)
//
// Where this spec checks where the map ended up, it works the answer out from the slippy-map projection below rather
// than asking the map again: the view it starts from is known (start(): 40, -100 at zoom 14), so every expected
// center here is arithmetic the engine has no say in.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, tool, selected, addFeature, still, view } = require('./support/app');

guard(test);

const size = page => page.evaluate(() => MB.test.size());
const settings = page => page.locator('.tabs button[data-tab="settings"]').click();
const dataTab = page => page.locator('.tabs button[data-tab="data"]').click();

/* ---- the projection, written out: no app code and no map library in it ---- */
const WORLD = z => 256 * 2 ** z;
const toWorld = (ll, z) => ({
  x: (ll.lng + 180) / 360 * WORLD(z),
  y: (1 - Math.log(Math.tan(Math.PI / 4 + ll.lat * Math.PI / 360)) / Math.PI) / 2 * WORLD(z)
});
const fromWorld = (p, z) => ({
  lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * p.y / WORLD(z)))) * 180 / Math.PI,
  lng: p.x / WORLD(z) * 360 - 180
});
// The ground under a pixel of the map, and the center that would put a ground point under a pixel.
const groundAt = (v, sz, p) => fromWorld({ x: toWorld(v, v.zoom).x + p.x - sz.x / 2, y: toWorld(v, v.zoom).y + p.y - sz.y / 2 }, v.zoom);
const centerPutting = (ll, p, sz, z) => fromWorld({ x: toWorld(ll, z).x - (p.x - sz.x / 2), y: toWorld(ll, z).y - (p.y - sz.y / 2) }, z);
const closeTo = (got, want, deg) => Math.abs(got.lat - want.lat) < deg && Math.abs(got.lng - want.lng) < deg;

test('a drag pans the map by what was dragged, and the wheel zooms toward the pointer', async ({ page }) => {
  await start(page);
  const sz = await size(page), before = await view(page);
  const from = { x: 500, y: 350 }, dx = -120, dy = -50;
  const a = await at(page, from);

  // Read while the button is still down: a drag released at speed is carried on by the map's own inertia, which is
  // a glide of its own and not what this is about.
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + dx, a.y + dy, { steps: 12 });
  const panned = await view(page);
  await page.mouse.up();

  // (a pixel of the map is about 1e-4 degrees of longitude here: the tolerance is one of them, against a 130 px drag)
  const want = groundAt(before, sz, { x: sz.x / 2 - dx, y: sz.y / 2 - dy });
  expect(closeTo(panned, want, 1e-4), `dragged ${dx}, ${dy}: the center is ${panned.lat}, ${panned.lng}, not ${want.lat}, ${want.lng}`).toBe(true);
  expect(panned.zoom, 'a drag does not zoom').toBe(14);

  // the wheel: a notch is a quarter level, and the ground under the pointer stays under it
  await still(page);
  const atWheel = await view(page);
  const pivot = { x: 380, y: 420 }, q = await at(page, pivot);
  const ground = groundAt(atWheel, sz, pivot);
  await page.mouse.move(q.x, q.y);
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(() => MB.test.view().zoom === 14.25);
  await still(page);
  const zoomed = await view(page);
  const wanted = centerPutting(ground, pivot, sz, 14.25);
  expect(closeTo(zoomed, wanted, 2e-4), `zoomed toward ${pivot.x}, ${pivot.y}: the center is ${zoomed.lat}, ${zoomed.lng}, not ${wanted.lat}, ${wanted.lng}`).toBe(true);
});

test('the zoom buttons step to the next whole level', async ({ page }) => {
  await start(page);
  // from between two levels (where the wheel leaves the map): the button goes to the next whole one, not 15.25
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 14.25); });
  await page.waitForFunction(() => MB.test.view().zoom === 14.25);
  await page.locator('[data-mb-act="zoom-in"]').click();
  await page.waitForFunction(() => MB.test.view().zoom === 15);
  await still(page);
  expect((await view(page)).zoom).toBe(15);

  await page.locator('[data-mb-act="zoom-out"]').click();
  await page.waitForFunction(() => MB.test.view().zoom === 14);
  await still(page);
  expect((await view(page)).zoom).toBe(14);
});

test('the status line follows the pointer, and names the MGRS square when that grid is on', async ({ page }) => {
  await start(page);
  const sz = await size(page), v = await view(page);
  const coords = page.locator('#map .mb-status .coords');
  await expect(page.locator('#map .mb-status .zoom'), 'the zoom level, after a magnifier').toContainText('14');

  const p = { x: 520, y: 360 }, q = await at(page, p);
  await page.mouse.move(q.x, q.y);
  const want = groundAt(v, sz, p);
  await expect.poll(async () => {
    const [lat, lng] = (await coords.textContent()).split(',').map(Number);
    return Math.abs(lat - want.lat) < 1e-4 && Math.abs(lng - want.lng) < 1e-4;
  }, { message: `the coordinates under the pointer (${want.lat}, ${want.lng})` }).toBe(true);

  // the MGRS grid adds the reference of the point: longitude 100 west is grid zone 14
  await settings(page);
  await page.locator('#gridSection [data-grid="mgrs"]').click();
  await page.mouse.move(q.x + 10, q.y + 10);
  await expect(coords, 'the point as an MGRS reference too').toHaveText(/·\s*14[A-Z] [A-Z]{2} \d+ \d+/);
  await page.locator('#gridSection [data-grid="none"]').click();
  await page.mouse.move(q.x, q.y);
  await expect(coords, 'and without the grid it is coordinates alone').toHaveText(/^-?\d+\.\d+, -?\d+\.\d+$/);
});

test('the scale bar says how far the map goes, and follows the zoom and the units', async ({ page }) => {
  await start(page);
  const bar = page.locator('#map .mb-scale .mb-scale-labels span').last();
  // 200 px at latitude 40, zoom 14, is 1465 m of ground: the bar rounds to two blocks of 500 m
  await expect(bar).toHaveText('1,000 m');
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 15); });
  await page.waitForFunction(() => MB.test.view().zoom === 15);
  await expect(bar, 'a level in: half the ground, in two blocks of 300 m').toHaveText('600 m');

  await settings(page);
  await page.locator('#unitsSeg2 button[data-units="imperial"]').click();
  await expect(bar, 'and the same ground in feet').toHaveText(/\d[\d,]* ft$/);
});

test('the clock shows the time on the map once it is switched on', async ({ page }) => {
  await start(page);
  await expect(page.locator('#map .mb-clock'), 'off to begin with').toHaveCount(0);
  await settings(page);
  await page.locator('#setClock').check();
  await page.locator('[data-clock-mode="utc"]').click();
  const utc = page.locator('#map .mb-clock .mb-clock-line[data-kind="utc"]');
  await expect(utc.locator('.t'), 'the time, to the second').toHaveText(/^\d{2}:\d{2}:\d{2}$/);
  await expect(utc.locator('.z')).toHaveText('UTC');
  await page.locator('#setClock').uncheck();
  await expect(page.locator('#map .mb-clock')).toHaveCount(0);
});

test('the lat/long grid draws its labels along the edges, or along the center lines', async ({ page }) => {
  await start(page);
  // (each label is a box the size of its point, with the words in a span: the span is what shows)
  const labels = page.locator('#map .mb-grid-label.mb-grid-ll span');
  await expect(labels, 'no grid to begin with').toHaveCount(0);

  await settings(page);
  await page.locator('#gridSection [data-grid="latlon"]').click();
  await expect(labels.first()).toBeVisible();
  expect(await labels.count(), 'labels along both axes').toBeGreaterThan(1);
  await expect(page.locator('#map .mb-grid-label.mb-grid-v span').first(), 'a line of longitude, naming its hemisphere').toHaveText(/°[EW]$/);
  await expect(page.locator('#map .mb-grid-label.mb-grid-h span').first(), 'and one of latitude').toHaveText(/°[NS]$/);
  await expect(page.locator('#map .mb-grid-label.mb-grid-mid'), 'along the edges').toHaveCount(0);

  // along the center lines instead: the labels move in from the edges
  const map = await page.locator('#map').boundingBox();
  const leftmost = async () => Math.min(...(await page.locator('#map .mb-grid-label.mb-grid-h span').evaluateAll(els => els.map(e => e.getBoundingClientRect().left))));
  const edge = await leftmost();
  await page.locator('#gridSection [data-labels="center"]').click();
  await expect(page.locator('#map .mb-grid-label.mb-grid-ll.mb-grid-mid span').first()).toBeVisible();
  expect(await leftmost(), 'the latitude labels sit about the middle of the map now').toBeGreaterThan(edge + (map.width / 4));

  await page.locator('#gridSection [data-grid="none"]').click();
  await expect(labels).toHaveCount(0);
});

test('the MGRS grid names grid zones from far out and squares close in', async ({ page }) => {
  await start(page);
  await settings(page);
  await page.locator('#gridSection [data-grid="mgrs"]').click();
  const gzd = page.locator('#map .mb-grid-label.mb-grid-gzd span');
  const fine = page.locator('#map .mb-grid-label:is(.mb-grid-v, .mb-grid-h) span');

  // close in: the easting and northing lines of the square the map is in
  await expect(fine.first()).toBeVisible();
  await expect(gzd, 'no grid zone names this close in').toHaveCount(0);

  // far out: the grid zone designators, and no lines inside them
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 3); });
  await page.waitForFunction(() => MB.test.view().zoom === 3);
  await expect(gzd.first(), 'a zone number and its band letter').toHaveText(/^\d{1,2}[C-X]$/);
  expect(await gzd.count(), 'one per zone in view').toBeGreaterThan(1);
  await expect(fine, 'and nothing finer').toHaveCount(0);
});

test('isogonic lines are drawn with their declination, and a click tells it at the point', async ({ page }) => {
  await start(page);
  const lines = page.locator('#map .mb-decl-label span');
  await expect(lines, 'off to begin with').toHaveCount(0);

  // far enough out for whole lines to cross the view: they are 5 degrees apart here, and the agonic line runs
  // through the middle of North America
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 6); });
  await page.waitForFunction(() => MB.test.view().zoom === 6);
  await dataTab(page);
  await page.locator('#declSource [data-act="decl-toggle"]').check();
  await expect(lines.first(), 'each line says the declination along it').toHaveText(/^\d+(\.\d+)?°[EW]$/);

  // a click on the map says the declination there (central North America: a few degrees east)
  await tool(page, 'select');
  await click(page, { x: 460, y: 320 });
  const popup = page.locator('.mb-identify');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('Magnetic declination');
  const read = (await popup.textContent()).match(/(\d+(?:\.\d+)?)° E/);
  expect(read, 'with the angle, east or west').toBeTruthy();
  expect(+read[1], `at 40 N, 100 W the declination is a few degrees east, not ${read[1]}`).toBeGreaterThan(1);
  expect(+read[1]).toBeLessThan(12);
});

test('place names appear as the map is zoomed out, and a kind switched off takes its own away', async ({ page }) => {
  await start(page);
  await page.waitForFunction(() => MB.places && MB.places.list); // the names are read after start-up
  const cities = page.locator('#map :is(.mb-place-city, .mb-place-capital) span');
  const countries = page.locator('#map .mb-place-country span');
  // (a country's name sits in the middle of the country: a view this small holds no such point)
  await expect(countries, 'no country name on the map a street is drawn at').toHaveCount(0);

  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 5); });
  await page.waitForFunction(() => MB.test.view().zoom === 5);
  await expect(cities.first(), 'towns and cities of the area').toBeVisible();
  await expect(countries.first(), 'and the country they are in').toBeVisible();
  const n = await cities.count();

  await settings(page);
  await page.locator('#overlaySection input[data-place="cities"]').uncheck();
  await expect(cities, 'the city names go').toHaveCount(0);
  await expect(countries.first(), 'and the country names stay').toBeVisible();
  expect(n, 'there were city names to take away').toBeGreaterThan(0);
});

test('my location is drawn with its accuracy, is followed, is found again, and drops a pin', async ({ page, context }) => {
  await context.grantPermissions(['geolocation'], { origin: 'http://localhost:8080' });
  await context.setGeolocation({ latitude: 39.5, longitude: -99.5, accuracy: 120 });
  await start(page);

  await page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)').click();
  await page.waitForFunction(() => !!MB.test.location());
  expect(await page.evaluate(() => MB.test.location()), 'the dot and the ring of how accurate the fix is')
    .toEqual({ dot: true, ring: true, accuracy: 120 });
  await still(page);
  const on = await view(page);
  expect(Math.abs(on.lat - 39.5) + Math.abs(on.lng + 99.5), `the map went to the position: ${on.lat}, ${on.lng}`).toBeLessThan(0.01);

  // how far a point is from the middle of the map, in pixels (the map zoomed to the accuracy circle, so the zoom is
  // the app's choice and degrees would mean different distances)
  const offCenter = (lat, lng) => page.evaluate(([la, lo]) => {
    const p = MB.test.toPoint(la, lo), s = MB.test.size();
    return Math.round(Math.hypot(p.x - s.x / 2, p.y - s.y / 2));
  }, [lat, lng]);
  expect(await offCenter(39.5, -99.5), 'the position is in the middle of the map').toBeLessThan(5);

  // the position moves: the map goes with it
  await context.setGeolocation({ latitude: 39.5005, longitude: -99.4995, accuracy: 120 });
  await page.waitForFunction(() => MB.locate.fix && Math.abs(MB.locate.fix.latlng.lat - 39.5005) < 1e-9);
  await still(page);
  expect(await offCenter(39.5005, -99.4995), 'the map followed the new position').toBeLessThan(5);
  expect(await offCenter(39.5, -99.5), 'which is not where it was looking before').toBeGreaterThan(20);

  // the map moved by hand: it stays where it was put, and the way back shows
  const back = page.locator('.mb-locate-back');
  await expect(back).toBeHidden();
  const a = await at(page, { x: 500, y: 350 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x - 160, a.y - 80, { steps: 12 });
  await page.mouse.up();
  await still(page);
  expect(await page.evaluate(() => MB.locate.follow), 'it no longer follows').toBe(false);
  await expect(back).toBeVisible();
  expect(await offCenter(39.5005, -99.4995), 'and the map is off the position').toBeGreaterThan(100);

  await back.click();
  await still(page);
  expect(await offCenter(39.5005, -99.4995), 'back to the position').toBeLessThan(5);
  await expect(back).toBeHidden();

  // and a pin can be dropped where the position is, as an object of the project
  await page.locator('.mb-locate-pin').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const f = await page.evaluate(() => MB.serializeProject().features[0]);
  expect(f.type).toBe('marker');
  expect(f.name, 'named with the time it was taken').toMatch(/^My location, /);
  expect(Math.abs(f.latlng[0] - 39.5005) + Math.abs(f.latlng[1] + 99.4995), 'at the position itself').toBeLessThan(1e-6);
});

test('presenter mode puts the editing interface away, and an object still opens its popup', async ({ page }) => {
  await start(page);
  const stand = await addFeature(page, {
    type: 'polygon', points: [{ x: 300, y: 260 }, { x: 500, y: 260 }, { x: 500, y: 400 }, { x: 300, y: 400 }],
    name: 'Stand', attrs: { Capacity: '2,000' }
  });
  await tool(page, 'select');

  await page.locator('#presentBtn').click();
  await expect(page.locator('body')).toHaveClass(/presenting/);
  for (const sel of ['#topbar', '#toolbar', '#sidebar', '#map .mb-status']) {
    await expect(page.locator(sel), sel + ' is out of the way').toBeHidden();
  }

  // The map is wider than it was now that the panel has gone, and it keeps its center: the object sits elsewhere on
  // screen once the map has taken the room, so where to click is asked for after that and not before.
  await expect.poll(() => page.evaluate(() => MB.test.size().x === document.getElementById('map').clientWidth),
    { message: 'the map has taken the room the panel left' }).toBe(true);
  await click(page, await page.evaluate(i => MB.test.hitPoint(i), stand));
  const popup = page.locator('.mb-identify');
  await expect(popup, 'the object still tells what it is').toBeVisible();
  await expect(popup).toContainText('Capacity');
  await expect(popup).toContainText('2,000');
  expect(await selected(page), 'and nothing is selected for editing while presenting').toBe(null);
  await expect(popup.locator('.btn-row'), 'nor offered to be').toBeHidden();

  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/presenting/);
  await expect(page.locator('#toolbar')).toBeVisible();
});
