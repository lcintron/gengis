// The height of the ground under the pointer, in a real browser: off until it is switched on in Settings, then the
// value in the status line beside the coordinates it belongs to, in meters or feet, marked as an average when the map
// is zoomed out, nothing at all below the zoom floor, the source credited while it is on, and "no elevation data here"
// where the service has no tile. (Run with: npm run e2e)
//
// Both elevation services are answered from this file with a tile built here (support/ramp.js), whose height is
// 1,000 m plus the pixel's column plus a quarter of a meter per row, so a reading says which pixel of which tile the
// app read, in both directions (and a few cases answer with one height everywhere instead). The routes are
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
const { rampPng, flatPng } = require('./support/ramp');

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
// opts: missing (404), broken (dropped), flat (one height everywhere, for a reading of a known length), hold (a
// predicate on the address: those answers wait until release() is called, as a slow service does).
async function routeTiles(page, opts) {
  const o = opts || {};
  const hits = { mapterhorn: 0, aws: 0 };
  const held = [];
  const body = px => (o.flat == null ? rampPng(px) : flatPng(px, o.flat));
  for (const [which, pattern, px] of HOSTS) {
    await page.route(pattern, async route => {
      hits[which]++;
      if (o.missing) return route.fulfill({ status: 404, contentType: 'text/plain', headers: CORS, body: 'no tile' });
      if (o.broken) return route.abort('failed');
      if (o.hold && o.hold(route.request().url())) await new Promise(r => held.push(r));
      return route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: body(px) });
    });
  }
  return Object.assign(hits, {
    total: () => hits.mapterhorn + hits.aws,
    release: () => { held.splice(0).forEach(r => r()); }
  });
}

// Which tile of a level a point falls in, for a spec that has to name one address (all of it arithmetic of its own).
const tileAt = (ll, level, tileSize) => {
  const w = toWorld(ll, level), scale = tileSize / 256;
  return { x: Math.floor(w.x * scale / tileSize), y: Math.floor(w.y * scale / tileSize) };
};

// The pointer over a point of the map, and the status line settled for it.
async function hover(page, p) {
  const q = await at(page, p);
  await page.mouse.move(q.x, q.y);
  await idle(page);
}
const switchOn = async page => {
  await settings(page);
  await expect(page.locator('#setElevSource'), 'the source is not a choice while nothing is looked up').toBeDisabled();
  // what ticking the box agrees to is readable before it is ticked, and not dimmed with the source list
  await expect(page.locator('#setElevHint'), 'the hint is readable while it is off').toBeVisible();
  await expect(page.locator('#setElevHint')).toContainText('Looks up elevation tiles from');
  expect(await page.locator('#setElevHint').evaluate(el => !el.closest('.disabled')), 'and is not inside the dimmed field').toBe(true);
  await page.locator('#setElevation').check();
  await expect(page.locator('#setElevSource'), 'the source can be picked once it is on').toBeEnabled();
};

// Every part of the status line stays inside the line, the line inside the map, and clear of what shares the map's
// bottom edge (the scale bar and the credits).
async function lineFits(page, what) {
  const map = await page.locator('#map').boundingBox();
  const bar = await page.locator('#map .mb-status').boundingBox();
  expect(bar, what + ': the status line is on screen').not.toBeNull();
  expect(bar.x + bar.width, what + ': inside the map').toBeLessThanOrEqual(map.x + map.width + 1);
  expect(bar.y + bar.height, what + ': above the bottom of the map').toBeLessThanOrEqual(map.y + map.height + 1);
  for (const part of ['.coords', '.elev', '.zoom']) {
    const where = page.locator('#map .mb-status ' + part);
    const b = await where.boundingBox();
    expect(b, what + ': ' + part + ' is on screen').not.toBeNull();
    expect(b.width, what + ': ' + part + ' has something to show').toBeGreaterThan(0);
    expect(b.x + b.width, what + ': ' + part + ' stays inside the status line').toBeLessThanOrEqual(bar.x + bar.width + 1);
    expect(b.y + b.height, what + ': ' + part + ' stays inside the status line').toBeLessThanOrEqual(bar.y + bar.height + 1);
    // and nothing of it is cut off: a part that cannot wrap would be, at this width
    const cut = await where.evaluate(el => el.scrollWidth - el.clientWidth);
    expect(cut, what + ': ' + part + ' is shown whole, not clipped by ' + cut + 'px').toBeLessThanOrEqual(1);
  }
  for (const other of ['#map .mb-scale', '#map [data-mb="credits"]']) {
    const o = await page.locator(other).boundingBox();
    if (!o) continue; // (not shown at this width)
    const clear = bar.x + bar.width <= o.x + 1 || o.x + o.width <= bar.x + 1 || bar.y + bar.height <= o.y + 1 || o.y + o.height <= bar.y + 1;
    expect(clear, `${what}: the status line (${Math.round(bar.x)},${Math.round(bar.y)} ${Math.round(bar.width)}x${Math.round(bar.height)}) is clear of ${other}`).toBe(true);
  }
}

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
  // and the hint says who is contacted and for which points
  await expect(page.locator('#setElevHint')).toHaveText(
    'Looks up elevation tiles from tiles.mapterhorn.com for the point shown in the status line, and for a point you pick in the map menu. A terrain model, not a survey.');

  await page.locator('#setElevSource').selectOption('aws');
  await expect(page.locator('#setElevHint'), 'the other host, once the other source is picked').toContainText('from elevation-tiles-prod.s3.amazonaws.com for the point');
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

test('on a phone-sized window the longest height still leaves the coordinates and the zoom on the map', async ({ page }) => {
  await start(page);
  // the deepest water on earth, which is the longest this readout can ever be: "\u2248 -10,994 m", and longer still in
  // feet, with the MGRS reference beside it
  await routeTiles(page, { flat: -10994 });
  await switchOn(page);
  await page.locator('#gridSection [data-grid="mgrs"]').click();
  await page.setViewportSize({ width: 375, height: 700 });
  await page.locator('#sheetClose').click(); // at this width the panel is a sheet over the bottom of the map
  await still(page);

  await page.evaluate(() => MB.test.setView(40, -100, 9)); // zoomed out, so the value carries its "about" mark too
  await still(page);
  await idle(page);
  await expect(coords(page), 'the coordinates and the MGRS reference').toHaveText(/\u00b7\s*14[A-Z] [A-Z]{2} \d+ \d+/);
  await expect(elevText(page)).toHaveText('\u2248 -10,994 m');
  await lineFits(page, 'the deepest water, in meters');

  await page.locator('#sidebarToggle').click(); // the sheet back up, to change the units from the panel
  await settings(page);
  await page.locator('#unitsSeg2 button[data-units="imperial"]').click();
  await page.locator('#sheetClose').click();
  await still(page);
  await idle(page);
  await expect(elevText(page)).toHaveText('\u2248 -36,070 ft');
  await lineFits(page, 'the deepest water, in feet');

  // and the highest ground, which is the longest a height above the sea can be
  await routeTiles(page, { flat: 8849 });
  await page.evaluate(() => MB.test.setView(27.9881, 86.925, 9));
  await still(page);
  await idle(page);
  await expect(elevText(page)).toHaveText('\u2248 29,032 ft');
  await lineFits(page, 'the highest ground, in feet');
});

test('a height from an earlier press never takes the place of the one just asked for', async ({ page }) => {
  await start(page);
  const sz = await size(page), v = await view(page);
  const first = { x: 300, y: 250 }, second = { x: 700, y: 250 }; // (apart across the ramp, which climbs fastest that way)
  // the menu asks at the source's full detail (level 17): the first press's tile is the one kept waiting
  const t = tileAt(groundAt(v, sz, first), 17, 512);
  const hits = await routeTiles(page, { hold: u => u.includes(`/17/${t.x}/${t.y}.`) });
  await switchOn(page);
  await still(page);
  await tool(page, 'select');
  const toast = page.locator('#mb-toast');

  await rightClick(page, first);
  await menuItem(page, 'Elevation').click();
  await expect(toast, 'the first press is still waiting on the service').toHaveText('Looking up elevation\u2026');
  const firstLL = await atShown(page); // the point it was pressed at, as the line beside it says

  await rightClick(page, second);
  await menuItem(page, 'Elevation').click();
  await expect(toast, 'the point just pressed answers').toHaveText(/^Elevation: [\d,]+ m$/);
  const secondLL = await atShown(page);
  const wantSecond = rampAt(secondLL, 17, 512), wantFirst = rampAt(firstLL, 17, 512);
  expect(Math.abs(wantFirst - wantSecond), 'the two points read far enough apart for this to mean something').toBeGreaterThan(20);
  const said = shown(await toast.textContent());
  expect(Math.abs(said - wantSecond), `the toast says ${said} m, the ramp says ${wantSecond.toFixed(1)} m there`).toBeLessThanOrEqual(4);

  // Every word the toast says from here on is written down, so a late answer cannot slip past between two reads.
  await page.evaluate(() => {
    window.toastSaid = [];
    const el = document.getElementById('mb-toast');
    new MutationObserver(() => window.toastSaid.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
  });
  hits.release(); // the first press's tile arrives at last
  await idle(page);

  // a third press, at the second point again, is the marker: once its own words are on the screen, anything the
  // first press had to say has long since had its chance
  await rightClick(page, second);
  await menuItem(page, 'Elevation').click();
  await expect(toast).toHaveText(/^Elevation: [\d,]+ m$/);
  const heard = await page.evaluate(() => window.toastSaid);
  for (const height of heard.filter(t => /^Elevation: /.test(t)).map(shown)) {
    expect(Math.abs(height - wantSecond), `"${height} m" was said, and only the point last pressed may speak`
      + ` (the first press's point reads ${wantFirst.toFixed(1)} m; heard: ${heard.join(' / ')})`).toBeLessThanOrEqual(4);
  }
  expect(shown(await toast.textContent()), 'and what stands is the point last pressed').toBe(said);
});

test('a press that is refused silences the one before it', async ({ page }) => {
  await start(page);
  const sz = await size(page), v = await view(page);
  const first = { x: 300, y: 250 };
  const t = tileAt(groundAt(v, sz, first), 17, 512);
  const hits = await routeTiles(page, { hold: u => u.includes(`/17/${t.x}/${t.y}.`) });
  await switchOn(page);
  await still(page);
  await tool(page, 'select');
  const toast = page.locator('#mb-toast');

  await rightClick(page, first);
  await menuItem(page, 'Elevation').click();
  await expect(toast, 'the first press is waiting on the service').toHaveText('Looking up elevation\u2026');

  // zoomed out past the floor, the next press is refused out of hand - and that refusal is the last word: the
  // height of the point pressed before it must not arrive afterwards and stand there
  await page.evaluate(() => MB.test.setView(40, -100, 7));
  await still(page);
  await page.evaluate(() => {
    window.toastSaid = [];
    const el = document.getElementById('mb-toast');
    new MutationObserver(() => window.toastSaid.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await rightClick(page, { x: 500, y: 300 });
  await menuItem(page, 'Elevation').click();
  await expect(toast).toHaveText('Zoom in for elevation');

  hits.release();
  await idle(page);
  // the marker: a lookup of its own, made after the released answer, puts something on the screen
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await still(page);
  await rightClick(page, { x: 520, y: 300 });
  await menuItem(page, 'Elevation').click();
  await expect(toast).toHaveText(/^Elevation: [\d,]+ m$/);
  const heard = await page.evaluate(() => window.toastSaid);
  expect(heard.indexOf('Zoom in for elevation'), 'the refusal was said').toBeGreaterThanOrEqual(0);
  expect(heard.filter(t => /^Elevation: /.test(t)).length,
    `only the last press spoke a height (heard: ${heard.join(' / ')})`).toBe(1);
});

test('presenting hides the height and looks nothing up, and leaving brings it back', async ({ page }) => {
  await start(page);
  const hits = await routeTiles(page);
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);

  // The panel is put away first, so the map keeps its width through what follows. (Entering presenter mode still
  // resizes the map, because the top bar goes too, and the move that follows would make the readout notice a moment
  // later anyway - so what is measured here is that it notices at once, in the same breath as the click.)
  await page.locator('#sidebarToggle').click();
  await still(page);
  await page.evaluate(() => MB.test.setView(44, -104, 14)); // ground none of whose tiles are in hand
  await still(page);
  await idle(page);
  const sz = await size(page), v = await view(page);
  const p = { x: 180, y: 300 };
  expect(tileAt(groundAt(v, sz, p), 13, 512), 'the point to hover is in another tile than the center, so a want for it means a request')
    .not.toEqual(tileAt(v, 13, 512));

  const before = hits.total();
  const q = await at(page, p);
  await page.mouse.move(q.x, q.y); // a want, waiting out its 120 ms
  // presenter mode, and the readout's own state read in the same task as the click: the line is put away by
  // presenter mode itself, with nothing of the map's in between
  const awayAtOnce = await page.evaluate(() => {
    document.getElementById('presentBtn').click();
    return document.querySelector('#map .mb-status .elev').hidden;
  });
  expect(awayAtOnce, 'the height is put away the moment presenting starts').toBe(true);
  await expect(page.locator('body')).toHaveClass(/presenting/);
  await expect(page.locator('#map .mb-status'), 'the whole line is out of the way').toBeHidden();
  await idle(page);
  // a timer of the page's own, set after the hover: when it has fired, the 120 ms the readout waits before asking
  // has certainly gone by, however busy the machine was
  await page.evaluate(() => new Promise(r => setTimeout(r, 250)));
  expect(hits.total(), 'the tile the pointer was waiting for is not asked for once the line is hidden').toBe(before);

  // and a move of the map while presenting asks for nothing either
  await page.evaluate(() => MB.test.setView(41, -101, 14));
  await still(page);
  await idle(page);
  expect(hits.total(), 'no tile for a hidden readout').toBe(before);

  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/presenting/);
  await expect(page.locator('#map .mb-status')).toBeVisible();
  await expect(elevBox(page), 'and the height is back').toBeVisible();
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);
  expect(hits.total(), 'asked for once it is being shown again').toBeGreaterThan(before);
});

test('an exported picture carries the base map\'s credit and not the readout\'s', async ({ page }) => {
  // a real export, from the Project menu to the saved file: what the picture carries is what the export draws onto
  // the canvas, so that is what is watched here - every word it writes with fillText
  await start(page, { tiles: true });
  await routeTiles(page);
  await switchOn(page);
  await hover(page, { x: 520, y: 360 });
  await expect(elevText(page), 'a height is being shown').toHaveText(/^[\d,]+ m$/);
  await expect(credits(page), 'and the source is credited on the map while it is on').toContainText('Mapterhorn');

  await page.evaluate(() => {
    window.drawnText = [];
    const proto = CanvasRenderingContext2D.prototype, was = proto.fillText;
    proto.fillText = function (text) { window.drawnText.push(String(text)); return was.apply(this, arguments); };

    // The export is kept real to its last step, and only the saving of the file is stopped: a browser writes a
    // download into the person's own Downloads folder, and a test suite has no business leaving anything there. The
    // app hands the browser an anchor carrying a download attribute (js/util.js, MB.download), so that one click
    // does nothing while this case runs - everything before it, the drawing included, happens as it always does.
    window.savedFiles = [];
    const anchor = HTMLAnchorElement.prototype, click = anchor.click;
    anchor.click = function () {
      if (this.hasAttribute('download')) { window.savedFiles.push(this.getAttribute('download')); return undefined; }
      return click.apply(this, arguments);
    };
    window.letSaveAgain = () => { anchor.click = click; };
  });
  await page.locator('#moreBtn').click(); // the project menu lives in the panel that slides in from the left
  await page.locator('#moreMenu [data-act="export"]').click();
  await expect(page.locator('#exportDialog')).toBeVisible();
  await page.locator('#exportDialog [data-k="scale"][data-v="1"]').click(); // the map at screen detail: no deeper tiles to wait for
  await page.locator('#exportDialog [data-act="export"]').click();
  await expect(page.locator('#mb-toast.show'), 'the picture was written').toContainText('Exported ');
  // the export really did reach the save: the file it handed the browser is the picture it had just drawn
  expect(await page.evaluate(() => window.savedFiles), 'one picture was handed over to be saved')
    .toEqual([expect.stringMatching(/\.png$/)]);
  await page.evaluate(() => window.letSaveAgain());

  const drawn = await page.evaluate(() => window.drawnText);
  expect(drawn.join(' | '), 'the base map is credited in the picture').toContain('Esri');
  expect(drawn.join(' | '), 'the readout\'s source is not: a picture has no pointer and no readout')
    .not.toContain('Mapterhorn');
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
  await expect(toast, 'the height of the point it was opened at, named, with no "≈" to it').toHaveText(/^Elevation: [\d,]+ m$/);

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
