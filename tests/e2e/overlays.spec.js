// The map itself and what is drawn over it, in a real browser: panning and zooming, the zoom buttons, the readouts
// in the corners (coordinates, zoom, scale bar, clock), the lat/long and MGRS grids, the isogonic lines and the
// declination at a point, place names, my location, and presenter mode. (Run with: npm run e2e)
//
// Where this spec checks where the map ended up, it works the answer out from the slippy-map projection below rather
// than asking the map again: the view it starts from is known (start(): 40, -100 at zoom 14), so every expected
// center here is arithmetic the engine has no say in.
//
// The grids, the isogonic lines and the place names are drawn inside the map, under the user's own objects, so they
// are no part of the page: MB.test.overlayLabels says what each of them reads, the classes the stylesheet styles it
// by, where it is and whether it is on screen. The lines themselves are checked by hand (tests/parity/checklist.md,
// OV-01 to OV-03).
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
  // Waited for, not read in the same breath as the move: this engine pans as each move arrives, another may hold it
  // for the next frame. What is waited for is where the whole drag should leave the map - "the center moved at all"
  // is already true after the first of the twelve steps, which would read a late engine one step short.
  // (a pixel of the map is about 1e-4 degrees of longitude here: the tolerance is one of them, against a 130 px drag)
  const want = groundAt(before, sz, { x: sz.x / 2 - dx, y: sz.y / 2 - dy });
  let panned = before;
  await expect.poll(async () => {
    panned = await view(page);
    return closeTo(panned, want, 1e-4) ? 'there' : `${panned.lat}, ${panned.lng}`;
  }, { message: `dragged ${dx}, ${dy}: the center should end up at ${want.lat}, ${want.lng}` }).toBe('there');
  await page.mouse.up();
  expect(panned.zoom, 'a drag does not zoom').toBe(14);

  // the wheel: a notch is a quarter level, and the ground under the pointer stays under it
  await still(page);
  const atWheel = await view(page);
  const pivot = { x: 380, y: 420 }, q = await at(page, pivot);
  const ground = groundAt(atWheel, sz, pivot);
  await page.mouse.move(q.x, q.y);
  // a notch is a quarter of a level and the glide settles there: the app's own wheel handling (js/app.js, wheelGlide),
  // which whatever draws the map next is held to as well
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

  // Two quick presses are two levels: the second counts from the level the first one is still gliding to, not from
  // the frame on screen.
  const zoomIn = page.locator('[data-mb-act="zoom-in"]');
  await zoomIn.click();
  await zoomIn.click();
  await page.waitForFunction(() => MB.test.view().zoom === 16);
  await still(page);
  expect((await view(page)).zoom, 'pressed twice over, two levels').toBe(16);
});

test('the map goes as far out as a project asks, and no further out of the world than Mercator reaches', async ({ page }) => {
  await start(page);
  // A view saved from far out comes back as it was saved - the whole world in a window taller than it, which is
  // where a map engine is tempted to zoom back in and re-center on the equator of its own accord.
  await page.evaluate(() => MB.test.setView(20, 10, 1));
  await still(page);
  const far = await view(page);
  expect(far.zoom, 'zoom 1, however tall the window is').toBe(1);
  expect(Math.abs(far.lat - 20) + Math.abs(far.lng - 10), `the center is ${far.lat}, ${far.lng}`).toBeLessThan(1e-6);

  // And the poles are still where the map ends: a center past the projection's own limit is brought back to it.
  await page.evaluate(() => MB.test.setView(89, 10, 3));
  await still(page);
  const pole = await view(page);
  expect(pole.lat, `the center stops where the projection does (${pole.lat})`).toBeGreaterThan(85);
  expect(pole.lat, 'and goes no further').toBeLessThan(85.06);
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

test('flat, the scale bar leaves its middle figure out only where the end one would cover it', async ({ page }) => {
  await start(page);
  for (const units of ['metric', 'imperial', 'nautical']) {
    const wrong = await page.evaluate(async units => {
      MB.setUnits(units);
      const out = [], [, mid, end] = document.querySelectorAll('#map .mb-scale .mb-scale-labels span');
      for (let z = 2; z <= 19; z += 0.25) {
        MB.test.setView(40, -100, z);
        await new Promise(r => requestAnimationFrame(r));
        const was = mid.style.display, shown = was !== 'none';
        mid.style.display = ''; // (measured whether it is shown or not)
        const gap = end.getBoundingClientRect().left - mid.getBoundingClientRect().right;
        mid.style.display = was;
        if (Math.abs(gap) > 0.1 && shown !== (gap > 0)) out.push(`zoom ${z}: ${mid.textContent} | ${end.textContent}, ${gap.toFixed(1)} px apart, ${shown ? 'shown' : 'hidden'}`);
      }
      return out;
    }, units);
    expect(wrong, units).toEqual([]);
  }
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
  // The grid's labels are drawn inside the map, under the user's own objects, so they are no part of the page:
  // MB.test.overlayLabels says what each of them reads, where it is and whether it is on screen.
  const labels = async pick => (await page.evaluate(() => MB.test.overlayLabels('grid')))
    .filter(l => l.classes.includes('mb-grid-ll') && (!pick || l.classes.includes(pick)));
  expect(await labels(), 'no grid to begin with').toEqual([]);

  await settings(page);
  await page.locator('#gridSection [data-grid="latlon"]').click();
  await expect.poll(async () => (await labels()).length, { message: 'labels along both axes' }).toBeGreaterThan(1);
  expect((await labels('mb-grid-v'))[0].text, 'a line of longitude, naming its hemisphere').toMatch(/°[EW]$/);
  expect((await labels('mb-grid-h'))[0].text, 'and one of latitude').toMatch(/°[NS]$/);
  expect(await labels('mb-grid-mid'), 'along the edges').toEqual([]);

  // along the center lines instead: the labels of the lines of latitude move in from the left edge. Where they are
  // is measured over the labels that are there, so how many there are is asked first: none at all would leave
  // nothing to measure and "they moved in" would be true of an empty map.
  const map = await page.locator('#map').boundingBox();
  // (a label whose picture the map is still drawing has no box yet: the measurement waits for the drawn ones)
  const latLabels = async mid => (await labels(mid ? 'mb-grid-mid' : 'mb-grid-h')).filter(l => l.classes.includes('mb-grid-h') && l.box);
  const leftmost = async mid => {
    await expect.poll(async () => (await latLabels(mid)).length, { message: 'there are labels of latitude to measure' }).toBeGreaterThan(0);
    return Math.min(...(await latLabels(mid)).map(l => l.box.x));
  };
  const edge = await leftmost(false);
  await page.locator('#gridSection [data-labels="center"]').click();
  expect(await leftmost(true), 'the latitude labels sit about the middle of the map now').toBeGreaterThan(edge + (map.width / 4));

  await page.locator('#gridSection [data-grid="none"]').click();
  await expect.poll(async () => (await labels()).length).toBe(0);
});

test('the MGRS grid names grid zones from far out and squares close in', async ({ page }) => {
  await start(page);
  await settings(page);
  await page.locator('#gridSection [data-grid="mgrs"]').click();
  const of = async pick => (await page.evaluate(() => MB.test.overlayLabels('grid'))).filter(l => pick(l.classes));
  const gzd = () => of(c => c.includes('mb-grid-gzd'));
  const fine = () => of(c => c.includes('mb-grid-v') || c.includes('mb-grid-h'));

  // close in: the easting and northing lines of the square the map is in
  await expect.poll(async () => (await fine()).length).toBeGreaterThan(0);
  expect(await gzd(), 'no grid zone names this close in').toEqual([]);

  // far out: the grid zone designators, and no lines inside them
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 3); });
  await page.waitForFunction(() => MB.test.view().zoom === 3);
  await expect.poll(async () => (await gzd()).length, { message: 'one per zone in view' }).toBeGreaterThan(1);
  expect((await gzd())[0].text, 'a zone number and its band letter').toMatch(/^\d{1,2}[C-X]$/);
  expect(await fine(), 'and nothing finer').toEqual([]);
});

test('what is drawn under the user\'s objects is drawn inside the map, below them', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 9));
  await still(page);
  await expect.poll(() => page.evaluate(() => MB.test.placeNames().filter(n => n.shown).length),
    { message: 'the map names the places in view' }).toBeGreaterThan(0);
  const names = await page.evaluate(() => MB.test.placeNames());
  expect(names.every(n => n.by === 'engine'), 'the map draws the names itself, not the page').toBe(true);
  expect(await page.evaluate(() => document.querySelectorAll('#map .mb-place').length),
    'so there is no element of the page for one').toBe(0);

  // and they are under the user's own objects: a filled shape over a name covers it, and takes the click
  const where = names.find(n => n.shown).at;
  const span = 120;
  const shape = await addFeature(page, { type: 'polygon', points: [
    { x: where.x - span, y: where.y - span }, { x: where.x + span, y: where.y - span },
    { x: where.x + span, y: where.y + span }, { x: where.x - span, y: where.y + span }],
    style: { color: '#ffff00', weight: 3, opacity: 1, fill: true, fillColor: '#ff00ff', fillOpacity: 1, fillPattern: 'solid' } });
  await still(page);
  expect(await page.evaluate(() => MB.test.paneUnder('mb-places', 'overlayPane')),
    'the names are drawn below the pane the user\'s objects are in').toBe(true);
  expect(await page.evaluate(p => MB.test.pickAt(p.x, p.y), where), 'and a click there reaches the shape').toBe(shape);
});

test('a grid line that several copies of the world show is drawn once', async ({ page }) => {
  await start(page);
  await settings(page);
  await page.locator('#gridSection [data-grid="mgrs"]').click();
  // far enough out for the map to show the world more than once over: the map draws each copy of what it is given
  // by itself, so a line sent once per copy would be drawn over itself
  await page.evaluate(() => MB.test.setView(20, 0, 1));
  await page.waitForFunction(() => MB.test.view().zoom === 1);
  await expect.poll(() => page.evaluate(() => MB.test.overlayLineParts('mgrs').parts),
    { message: 'the grid is drawn at this zoom' }).toBeGreaterThan(100);
  const wide = await page.evaluate(() => MB.test.overlayLineParts('mgrs'));
  expect(wide.repeats, 'no line is sent twice').toBe(0);

  // and one copy of the world holds the same lines: nothing was dropped along with the repeats
  await page.evaluate(() => MB.test.setView(20, 0, 2));
  await page.waitForFunction(() => MB.test.view().zoom === 2);
  await expect.poll(() => page.evaluate(() => MB.test.overlayLineParts('mgrs').parts)).toBe(wide.parts);
});

test('isogonic lines are drawn with their declination, and a click tells it at the point', async ({ page }) => {
  await start(page);
  const lines = () => page.evaluate(() => MB.test.overlayLabels('declination'));
  expect(await lines(), 'off to begin with').toEqual([]);

  // far enough out for whole lines to cross the view: they are 5 degrees apart here, and the agonic line runs
  // through the middle of North America
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 6); });
  await page.waitForFunction(() => MB.test.view().zoom === 6);
  await dataTab(page);
  await page.locator('#declSource [data-act="decl-toggle"]').check();
  await expect.poll(async () => (await lines()).length).toBeGreaterThan(0);
  expect((await lines())[0].text, 'each line says the declination along it').toMatch(/^\d+(\.\d+)?°[EW]$/);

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

test('a place name waits for the zoom it belongs to, and a kind switched off takes its own away', async ({ page }) => {
  await start(page);
  await page.waitForFunction(() => MB.places && MB.places.list); // the names are read after start-up
  const places = async pick => (await page.evaluate(() => MB.test.overlayLabels('places'))).filter(l => pick(l.classes));
  const cities = () => places(c => c.includes('mb-place-city') || c.includes('mb-place-capital'));
  const countries = () => places(c => c.includes('mb-place-country'));
  // (a country's name sits in the middle of the country: a view this small holds no such point)
  expect(await countries(), 'no country name on the map a street is drawn at').toEqual([]);

  // the kinds, switched off one at a time
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 5); });
  await page.waitForFunction(() => MB.test.view().zoom === 5);
  await expect.poll(async () => (await cities()).length, { message: 'towns and cities of the area' }).toBeGreaterThan(0);
  await expect.poll(async () => (await countries()).length, { message: 'and the country they are in' }).toBeGreaterThan(0);
  const n = (await cities()).length;

  await settings(page);
  const kind = k => page.locator(`#overlaySection input[data-place="${k}"]`);
  await kind('cities').uncheck();
  await expect.poll(async () => (await cities()).length, { message: 'the city names go' }).toBe(0);
  expect((await countries()).length, 'and the country names stay').toBeGreaterThan(0);
  expect(n, 'there were city names to take away').toBeGreaterThan(0);

  // A town the names hold back until a zoom of its own, with the map taken to it so that it is in view either way:
  // the view's own edges then decide nothing and the zoom it waits for is what is left to decide it. Only the town
  // names are left on, because a name of a kind that matters more takes the place of one it would cover - the
  // country's own name sits at the middle of the country, which is where a capital tends to sit too.
  // Moroni is named rather than searched for: an island capital in the Indian Ocean, so no bigger name is near
  // enough to take its place, and its zoom is a whole level (the map settles on quarter levels, so a name that
  // waits for a fraction of one could never be looked at from exactly its own zoom). Should a rebuild of
  // data/places.js change that, the two checks below say so instead of failing over the zoom rule itself.
  await kind('cities').check();
  await kind('countries').uncheck();
  await kind('marine').uncheck();
  const held = await page.evaluate(() => (MB.places.list || []).find(p => p.kind === 'cities' && p.name === 'Moroni') || null);
  expect(held, 'the names still hold Moroni').toBeTruthy();
  expect(Number.isInteger(held.min) && held.min >= 6 && held.min <= 9,
    `Moroni still waits for a whole zoom level between 6 and 9, not ${held.min}`).toBe(true);
  const drawn = name => page.evaluate(n => MB.test.overlayLabels('places').some(l => l.text === n), name);
  const lookAt = async zoom => {
    await page.evaluate(([p, z]) => MB.test.setView(p.lat, p.lon, z), [held, zoom]);
    await page.waitForFunction(z => MB.test.view().zoom === z, zoom);
  };
  // its own zoom first: the name has to be there before its absence a level out means anything (and the absence is
  // then a wait of its own, not a reading taken before the names were drawn)
  await lookAt(held.min);
  await expect.poll(() => drawn(held.name), { message: `${held.name} is drawn from zoom ${held.min} on` }).toBe(true);
  await lookAt(held.min - 1);
  await expect.poll(() => drawn(held.name), { message: `and is held back one level out of its own zoom (${held.min})` }).toBe(false);
});

test('my location is drawn with its accuracy, is followed, is found again, and drops a pin', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['geolocation'], { origin: baseURL }); // (the address the config serves the app at)
  await context.setGeolocation({ latitude: 39.5, longitude: -99.5, accuracy: 120 });
  await start(page);

  const fix = page => page.evaluate(() => MB.test.location());
  const fixAt = async (page, lat) => page.waitForFunction(la => { const l = MB.test.location(); return !!l && Math.abs(l.at.lat - la) < 1e-9; }, lat);

  await page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)').click();
  await fixAt(page, 39.5);
  expect(await fix(page), 'the position, the dot and the ring of how accurate the fix is')
    .toEqual({ at: { lat: 39.5, lng: -99.5 }, dot: true, ring: true, accuracy: 120 });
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
  await fixAt(page, 39.5005);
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
  const away = await view(page);
  expect(await offCenter(39.5005, -99.4995), 'and the map is off the position').toBeGreaterThan(100);

  // it is the map that stays, not only the flag: another fix arrives and the view does not move with it
  await context.setGeolocation({ latitude: 39.501, longitude: -99.499, accuracy: 120 });
  await fixAt(page, 39.501);
  await still(page);
  expect(await view(page), 'a fix while the map is off the position leaves the map where it was put').toEqual(away);
  expect((await fix(page)).at, 'though the position itself has moved on').toEqual({ lat: 39.501, lng: -99.499 });

  await back.click();
  await still(page);
  expect(await offCenter(39.501, -99.499), 'back to the position').toBeLessThan(5);
  await expect(back).toBeHidden();

  // and a pin can be dropped where the position is, as an object of the project
  await page.locator('.mb-locate-pin').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const f = await page.evaluate(() => MB.serializeProject().features[0]);
  expect(f.type).toBe('marker');
  expect(f.name, 'named with the time it was taken').toMatch(/^My location, /);
  expect(Math.abs(f.latlng[0] - 39.501) + Math.abs(f.latlng[1] + 99.499), 'at the position itself').toBeLessThan(1e-6);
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
