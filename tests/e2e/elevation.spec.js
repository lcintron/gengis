// The height of the ground under the pointer, in a real browser: off until it is switched on in Settings, then the
// value in the status line beside the coordinates it belongs to, in meters or feet, marked as an average when the map
// is zoomed out, nothing at all below the zoom floor, the source credited while it is on, and "no elevation data here"
// where the service has no tile. (Run with: npm run e2e)
//
// Both elevation services are answered from this file with a tile built here (support/ramp.js), whose height is
// 1,000 m plus the pixel's column, so a reading says which pixel of which tile the app read. The routes are
// registered after start(), which blocks everything outside the server under test: Playwright tries handlers in
// reverse order of registration, so these win - and the first case below is what proves it, because a blocked
// request would leave no height to read at all.
//
// The expected height is worked out here from the slippy-map arithmetic every tile server states ((lng + 180) / 360
// of the level's pixels), with none of the app's code in it. Mapterhorn is 512 px tiles at round(zoom) - 1; the
// status line's point is read from the coordinates shown beside it, which is the invariant this readout rests on:
// the height belongs to those coordinates.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, rightClick, tool, still, view } = require('./support/app');
const { rampPng } = require('./support/ramp');

guard(test);

const size = page => page.evaluate(() => MB.test.size());
const settings = page => page.locator('.tabs button[data-tab="settings"]').click();
const idle = page => page.evaluate(() => MB.test.elevationIdle());
const elevBox = page => page.locator('#map .mb-status .elev');
const elevText = page => page.locator('#map .mb-status .elev span:last-child');
const coords = page => page.locator('#map .mb-status .coords');
const credits = page => page.locator('[data-mb="credits"]');
const menuItem = (page, label) => page.locator('.mb-ctx:not(.sub) li', { hasText: label });

/* ---- the projection and the ramp, written out: no app code in either ---- */
const WORLD = z => 256 * 2 ** z;
const toWorld = (ll, z) => ({
  x: (ll.lng + 180) / 360 * WORLD(z),
  y: (1 - Math.log(Math.tan(Math.PI / 4 + ll.lat * Math.PI / 360)) / Math.PI) / 2 * WORLD(z)
});
const fromWorld = (p, z) => ({
  lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * p.y / WORLD(z)))) * 180 / Math.PI,
  lng: p.x / WORLD(z) * 360 - 180
});
const groundAt = (v, sz, p) => fromWorld({ x: toWorld(v, v.zoom).x + p.x - sz.x / 2, y: toWorld(v, v.zoom).y + p.y - sz.y / 2 }, v.zoom);

// What the ramp reads at a point: where the point falls inside its tile, in that level's own pixels, then bilinear
// between pixel centers - which on a ramp is the position itself, half a pixel back - clamped at the tile's first
// and last half pixel, in each direction on its own. The ramp is 1,000 m + the column + a quarter of the row, so a
// reading that is out by a pixel in either direction, or taken from a corner, shows up here.
const rampAt = (ll, level, tileSize) => {
  const px = (v, size) => { const inTile = v - Math.floor(v / size) * size; return Math.min(size - 1, Math.max(0, inTile - 0.5)); };
  const w = toWorld(ll, level) , scale = tileSize / 256; // (toWorld is in 256 px tiles)
  return 1000 + px(w.x * scale, tileSize) + px(w.y * scale, tileSize) / 4;
};
// Mapterhorn: 512 px tiles, one level coarser than the map's zoom. AWS: 256 px at the map's own level.
const mapterhornAt = (ll, mapZoom) => rampAt(ll, Math.round(mapZoom) - 1, 512);
const awsAt = (ll, mapZoom) => rampAt(ll, Math.round(mapZoom), 256);
const shown = text => Number(String(text).replace(/[^\d.-]/g, '')); // "≈ 1,455 m" -> 1455
// The height the ramp holds at the point the status line says it is showing: the coordinates beside the value are
// the point the value belongs to, which is the invariant this readout rests on.
const atShown = async page => {
  const [lat, lng] = (await coords(page).textContent()).split(',').map(Number);
  return { lat, lng };
};
const wanted = async (page, v) => mapterhornAt(await atShown(page), v.zoom);

/* ---- both services, answered from here, with every request counted ---- */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
const HOSTS = [
  ['mapterhorn', 'https://tiles.mapterhorn.com/**', 512],
  ['aws', 'https://elevation-tiles-prod.s3.amazonaws.com/**', 256]
];
async function routeTiles(page, opts) {
  const o = opts || {};
  const hits = { mapterhorn: 0, aws: 0 };
  for (const [which, pattern, px] of HOSTS) {
    await page.route(pattern, route => {
      hits[which]++;
      if (o.missing) return route.fulfill({ status: 404, contentType: 'text/plain', headers: CORS, body: 'no tile' });
      if (o.broken) return route.abort('failed');
      return route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: rampPng(px) });
    });
  }
  return Object.assign(hits, { total: () => hits.mapterhorn + hits.aws });
}

// The pointer over a point of the map, and the status line settled for it.
async function hover(page, p) {
  const q = await at(page, p);
  await page.mouse.move(q.x, q.y);
  await idle(page);
}
const switchOn = async page => {
  await settings(page);
  await expect(page.locator('#setElevSource'), 'the source is not a choice while nothing is looked up').toBeDisabled();
  await page.locator('#setElevation').check();
  await expect(page.locator('#setElevSource'), 'the source can be picked once it is on').toBeEnabled();
};

test('switched on, the height read at a point is the one in the tile the arithmetic names', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page); // after start(): these answer, where everything outside is otherwise blocked
  await switchOn(page);
  await still(page);

  // Several points, well apart and well inside their tiles, and the ramp climbs in both directions: a tile drawn a
  // pixel out, read from a corner, or read at the wrong size cannot match all of these.
  const sz = await size(page), v = await view(page);
  for (const p of [{ x: 300, y: 220 }, { x: 520, y: 360 }, { x: 700, y: 480 }]) {
    const ll = groundAt(v, sz, p);
    const want = mapterhornAt(ll, v.zoom);
    const got = await page.evaluate(q => MB.test.elevation(q.lat, q.lng), ll);
    // null here would mean the request never reached this file (the outside block won) or the tile was not decoded
    expect(got, `the service answered for ${p.x},${p.y} and the tile was decoded`).not.toBeNull();
    expect(Math.abs(got - want), `${got} m where the ramp says ${want} m at ${p.x},${p.y}`).toBeLessThan(0.01);
  }
  expect(hits.mapterhorn, 'and they were asked for').toBeGreaterThan(0);
  expect(hits.aws, 'only the source that is chosen').toBe(0);

  // the other source is read from tiles of another size, decoded on the same canvas as the ones before it
  await page.locator('#setElevSource').selectOption('aws');
  for (const p of [{ x: 320, y: 240 }, { x: 660, y: 450 }]) {
    const ll = groundAt(v, sz, p);
    const want = awsAt(ll, v.zoom);
    const got = await page.evaluate(q => MB.test.elevation(q.lat, q.lng), ll);
    expect(got, `AWS answered for ${p.x},${p.y}`).not.toBeNull();
    expect(Math.abs(got - want), `${got} m where its 256 px ramp says ${want} m`).toBeLessThan(0.01);
  }
  expect(hits.aws, 'from the other host').toBeGreaterThan(0);
});

test('a source kept from the last visit is read right, whichever tile size was decoded first', async ({ page }) => {
  await start(page);
  await routeTiles(page);
  await switchOn(page);
  await page.locator('#setElevSource').selectOption('aws');

  // the choice is kept on the device, so after a reload the first tile the page ever decodes is a 256 px one
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await page.waitForFunction(() => MB.test.view().zoom === 14);
  await still(page);
  const sz = await size(page), v = await view(page);
  const smaller = groundAt(v, sz, { x: 540, y: 380 });
  const gotSmall = await page.evaluate(q => MB.test.elevation(q.lat, q.lng), smaller);
  expect(gotSmall, 'the source it was left on is still the one it asks').not.toBeNull();
  expect(Math.abs(gotSmall - awsAt(smaller, v.zoom)), `${gotSmall} m from a 256 px tile`).toBeLessThan(0.01);

  // and the other source's larger tiles, decoded after them, are read at their own size: this point is the middle
  // of the far quarter of its 512 px tile, where a canvas still only 256 px wide would hold nothing at all
  await settings(page);
  await page.locator('#setElevSource').selectOption('mapterhorn');
  const w = toWorld({ lat: 40, lng: -100 }, 13);
  const tile = { x: Math.floor(w.x * 2 / 512), y: Math.floor(w.y * 2 / 512) };
  const far = fromWorld({ x: (tile.x * 512 + 400.5) / 2, y: (tile.y * 512 + 400.5) / 2 }, 13); // (fromWorld counts 256 px tiles)
  const gotBig = await page.evaluate(q => MB.test.elevation(q.lat, q.lng), far);
  expect(gotBig, 'the larger tile was decoded too').not.toBeNull();
  expect(Math.abs(gotBig - 1500), `${gotBig} m where pixel 400, 400 of the ramp is 1,500 m`).toBeLessThan(0.01);
  expect(Math.abs(gotBig - rampAt(far, 13, 512)), 'the same by the arithmetic the other readings use').toBeLessThan(0.01);
});

test('off until it is switched on: nothing is asked for, and no height is shown', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page);

  // a fresh profile: the pointer sweeps the map and nothing is contacted
  for (const p of [{ x: 400, y: 300 }, { x: 520, y: 360 }, { x: 640, y: 420 }]) await hover(page, p);
  await expect(elevBox(page), 'nothing where no height is looked up').toBeHidden();
  expect(hits.total(), 'no install asks anyone for anything until it is switched on').toBe(0);
  await expect(coords(page), 'the coordinates are there all the same').toHaveText(/^-?\d+\.\d+, -?\d+\.\d+$/);

  // switched on in Settings, the same pointer is asked about and the height appears beside the coordinates
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });
  await expect(elevBox(page)).toBeVisible();
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);
  expect(hits.total(), 'the tile under the pointer').toBeGreaterThan(0);
  expect(Math.abs(shown(await elevText(page).textContent()) - await wanted(page, await view(page))),
    'the height belongs to the coordinates beside it').toBeLessThanOrEqual(1);

  // and switched off again it goes, with nothing more asked for
  const after = hits.total();
  await page.locator('#setElevation').uncheck();
  await expect(elevBox(page), 'off again, there is no height on the map').toBeHidden();
  await hover(page, { x: 400, y: 300 });
  expect(hits.total(), 'and no tile of a point nobody is shown').toBe(after);
});

test('meters or feet by the unit setting, an average when zoomed out, and nothing below the zoom floor', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page);
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);
  const v = await view(page);
  // the ramp's height at the point the line itself says it is showing (a unit change redraws the line for the map
  // center, as the coordinates beside it do, so each reading is measured against the coordinates it was taken with)
  expect(Math.abs(shown(await elevText(page).textContent()) - await wanted(page, v)), 'meters under the pointer').toBeLessThanOrEqual(1);

  // imperial (and nautical) read feet, as every other height in the app does
  await page.locator('#unitsSeg2 button[data-units="imperial"]').click();
  await hover(page, { x: 521, y: 360 });
  await expect(elevText(page), 'the same height in feet').toHaveText(/^[\d,]+ ft$/);
  expect(Math.abs(shown(await elevText(page).textContent()) - (await wanted(page, v)) * 3.28084), 'the same height, in feet').toBeLessThanOrEqual(2);
  await page.locator('#unitsSeg2 button[data-units="metric"]').click();
  await hover(page, { x: 522, y: 360 });
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);
  expect(Math.abs(shown(await elevText(page).textContent()) - await wanted(page, v)), 'and meters again').toBeLessThanOrEqual(1);

  // zoomed out past the data's own detail the value is an average, and says so
  await page.evaluate(() => MB.test.setView(40, -100, 9));
  await still(page);
  await idle(page);
  await expect(elevText(page), 'an average over a larger patch').toHaveText(/^≈ [\d,]+ m$/);
  expect(Math.abs(shown(await elevText(page).textContent()) - rampAt({ lat: 40, lng: -100 }, 8, 512)),
    'the level a map zoom of 9 samples').toBeLessThanOrEqual(1);

  // below the floor nothing is shown and nothing is asked for: the value would be an average over a county
  // (the map keeps to whole zoom levels, so the floor itself is pinned to the hundredth in unit:elevation.test.js)
  const before = hits.total();
  await page.evaluate(() => MB.test.setView(40, -100, 7));
  await still(page);
  await idle(page);
  await expect(elevText(page)).toHaveText('—');
  await expect(elevBox(page)).toHaveAttribute('title', 'Zoom in for elevation');
  expect(hits.total(), 'nothing asked for at a zoom with nothing to say').toBe(before);

  // and at the floor itself it is read again: the floor is where the source says it is
  await page.evaluate(() => MB.test.setView(40, -100, 8));
  await still(page);
  await idle(page);
  await expect(elevText(page)).toHaveText(/^≈ [\d,]+ m$/);
  expect(hits.total(), 'at the floor itself the tile is asked for').toBeGreaterThan(before);
});

test('the source is credited while it is on, and a change of source changes the credit', async ({ page }) => {
  await start(page);
  await routeTiles(page);
  expect(await credits(page).textContent(), 'nothing of theirs is on the map to begin with').not.toContain('Mapterhorn');
  await switchOn(page);

  await expect(credits(page), 'the service the height came from is named').toContainText('Mapterhorn');
  // and the hint beside the choice says who is contacted for it
  await expect(page.locator('#setElevHint')).toContainText('Looks up elevation tiles from tiles.mapterhorn.com around the pointer');

  await page.locator('#setElevSource').selectOption('aws');
  await expect(page.locator('#setElevHint'), 'the other host, once the other source is picked').toContainText('from elevation-tiles-prod.s3.amazonaws.com around');
  await expect(credits(page), 'the other source is credited to the people whose data it is').toContainText('Mapzen');
  expect(await credits(page).textContent(), 'and the credit that came down is gone').not.toContain('Mapterhorn');

  // AWS has its own floor, further in than Mapterhorn's: its coarse levels are the rock under the ice sheets
  await page.evaluate(() => MB.test.setView(40, -100, 10));
  await still(page);
  await idle(page);
  await expect(elevText(page), 'nothing at a zoom this source has nothing true to say at').toHaveText('—');
  await expect(elevBox(page)).toHaveAttribute('title', 'Zoom in for elevation');
  await page.evaluate(() => MB.test.setView(40, -100, 11));
  await still(page);
  await idle(page);
  await expect(elevText(page), 'and a height from level 11 up').toHaveText(/^≈? ?[\d,]+ m$/);

  await page.locator('#setElevation').uncheck();
  await expect(credits(page), 'switched off, it has nothing on the map to be credited for').not.toContainText('Mapzen');
});

test('where the service has no tile the readout says so, and the same square is not asked for again', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page, { missing: true });
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });

  await expect(elevText(page), 'no height, rather than a wrong one').toHaveText('—');
  await expect(elevBox(page)).toHaveAttribute('title', 'No elevation data here');
  const asked = hits.total();
  expect(asked, 'it was asked for').toBeGreaterThan(0);
  // a point costs a tile, or two where the fall-back asks the level above as well - never a stream of them: a 404
  // that is not remembered would have the readout asking again on every tile that arrives
  expect(asked, `${asked} requests for the point under the pointer`).toBeLessThanOrEqual(6);

  for (let i = 0; i < 3; i++) await hover(page, { x: 520 + i, y: 360 });
  expect(hits.total(), 'a tile that is not there is remembered, not asked for again').toBe(asked);
});

test('a lookup that fails leaves no height and nothing broken', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page, { broken: true });
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });

  expect(hits.total(), 'the request went out').toBeGreaterThan(0);
  await expect(elevText(page), 'a failure is no height, never an old one').toHaveText('—');
  await expect(elevBox(page), 'and it says the lookup failed, not that the ground has no height')
    .toHaveAttribute('title', 'Elevation is not available right now');
  // (guard() fails this test if the page raised anything while the request was being dropped)
});

test('on a phone-sized window the height does not push the coordinates or the zoom off the map', async ({ page }) => {
  await start(page);
  await routeTiles(page);
  await switchOn(page);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.locator('#sheetClose').click(); // at this width the panel is a sheet over the bottom of the map
  await still(page);
  await hover(page, { x: 180, y: 300 });
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);

  // the line keeps to its corner, clear of the scale bar on the other side, and every part of it stays inside the
  // line: a value that cannot wrap would push the coordinates or the zoom out over the map
  const map = await page.locator('#map').boundingBox();
  const bar = await page.locator('#map .mb-status').boundingBox();
  expect(bar.x + bar.width, 'the status line stays inside the map').toBeLessThanOrEqual(map.x + map.width + 1);
  expect(bar.y + bar.height, 'and above its bottom edge').toBeLessThanOrEqual(map.y + map.height + 1);
  for (const part of ['.coords', '.elev', '.zoom']) {
    const b = await page.locator('#map .mb-status ' + part).boundingBox();
    expect(b, part + ' is on screen').not.toBeNull();
    expect(b.width, part + ' has something to show').toBeGreaterThan(0);
    expect(b.x + b.width, part + ' stays inside the status line').toBeLessThanOrEqual(bar.x + bar.width + 1);
    expect(b.y + b.height, part + ' stays inside the status line').toBeLessThanOrEqual(bar.y + bar.height + 1);
  }
});

test('the map menu looks up the point under the finger, and only while elevation is on', async ({ page }) => {
  await start(page);
  await routeTiles(page);
  await tool(page, 'select');

  await rightClick(page, { x: 620, y: 260 });
  await expect(menuItem(page, 'Elevation'), 'nothing in the menu contacts a service nobody switched on').toHaveCount(0);
  await expect(menuItem(page, "What's here?"), 'the menu itself is up').toHaveCount(1);
  await page.keyboard.press('Escape');

  await switchOn(page);
  await still(page);
  const v = await view(page);

  await rightClick(page, { x: 620, y: 260 });
  await expect(menuItem(page, 'Elevation')).toHaveCount(1);
  await menuItem(page, 'Elevation').click();
  const toast = page.locator('#mb-toast.show');
  await expect(toast, 'the height of the point it was opened at, with no "≈" to it').toHaveText(/^[\d,]+ m$/);

  // the point the pointer was over when the menu opened, as the status line shows it (the same event's point), and
  // what the ramp holds there at the source's full detail - level 17, not the level 13 the map is showing
  const ll = await atShown(page);
  const want = rampAt(ll, 17, 512), onScreen = mapterhornAt(ll, v.zoom);
  expect(Math.abs(want - onScreen), 'the two levels read far enough apart for this to mean something').toBeGreaterThan(20);
  expect(Math.abs(shown(await toast.textContent()) - want),
    `the toast says ${await toast.textContent()}; full detail is ${want.toFixed(1)} m, the level on screen ${onScreen.toFixed(1)} m`).toBeLessThanOrEqual(4);

  // and at a zoom where the source has nothing to say, it says so instead of looking anything up
  await page.evaluate(() => MB.test.setView(40, -100, 5));
  await still(page);
  await rightClick(page, { x: 500, y: 300 });
  await menuItem(page, 'Elevation').click();
  await expect(toast).toHaveText('Zoom in for elevation');
});
