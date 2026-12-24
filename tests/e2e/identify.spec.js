// Menus, the click popup and search in a real browser: the right-click menus of an object, of several objects and of
// the map; editing a text from the menu and from Properties; what a click on an object with attributes lists, and
// picking the object under it; a popup brought into view and dismissed; coordinate, MGRS and address searches; and
// the address bar opening the map at a place. (Run with: npm run e2e)
//
// A search pin and a popup are found by the app's own classes on elements the map positions (.mb-pin,
// .mb-data-popup): that holds only while the engine keeps them as elements of the page, and a hook would be needed
// instead if one became part of the engine's own drawing. A popup panned into view is the library's own doing today
// (ID-05): whatever draws the map next has to bring one into view itself for that test to pass.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, blockOutside, click, rightClick, tool, features, selected, addFeature, still, view } = require('./support/app');

guard(test);

const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const menu = page => page.locator('.mb-ctx:not(.sub)').first();
const item = (page, label) => page.locator('.mb-ctx:not(.sub) li', { hasText: label });
const identify = page => page.locator('.mb-identify');
const pin = page => page.locator('#map .mb-pin');

async function pick(page, id, shift) {
  const p = await hit(page, id);
  if (shift) await page.keyboard.down('Shift');
  await click(page, p);
  if (shift) await page.keyboard.up('Shift');
}

// A Nominatim answer of one place, served from the app's own origin (whichever port it is served on): nothing a
// test does leaves it.
const GEOCODER = '/__e2e/nominatim/search';
const geocoderUrl = page => new URL(page.url()).origin + GEOCODER;
const PLACE = {
  display_name: 'Mount <b>Wilson</b>, Colorado', lat: '37.8392', lon: '-107.9906', type: 'peak',
  boundingbox: ['37.8292', '37.8492', '-108.0006', '-107.9806']
};
async function routeGeocoder(page, body) {
  const url = geocoderUrl(page);
  await page.route(url + '**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await page.evaluate(u => { MB.settings.search = Object.assign({}, MB.settings.search, { geocoderSearchUrl: u }); }, url);
}
async function searchFor(page, text) {
  await page.locator('#searchInput').fill(text);
  await page.locator('#searchInput').press('Enter');
}

test('a right-click opens the menu of the object, of a multi-selection, or of the map', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }, { x: 480, y: 330 }] });
  const marker = await addFeature(page, { type: 'marker', at: { x: 560, y: 420 } });
  await tool(page, 'select');

  // the object's own menu: what can be done to it, and to the layer it is on
  await rightClick(page, await hit(page, line));
  await expect(menu(page)).toBeVisible();
  for (const label of ['Properties…', 'Zoom to fit', 'Copy coordinates', 'Rename…', 'Duplicate', 'Move to layer', 'Delete']) {
    await expect(item(page, label), 'the object menu offers ' + label).toHaveCount(1);
  }
  await expect(item(page, 'Add marker here'), 'and nothing of the map menu').toHaveCount(0);

  // two objects selected: the menu is about both of them
  await page.keyboard.press('Escape');
  await pick(page, line);
  await pick(page, marker, true);
  expect(await page.evaluate(() => MB.multi.size)).toBe(2);
  await rightClick(page, await hit(page, marker));
  await expect(item(page, '2 objects selected')).toHaveCount(1);
  await expect(item(page, 'Delete 2 objects')).toHaveCount(1);
  await expect(item(page, 'Join lines'), 'a line is among them').toHaveCount(1);

  // the empty map: what can be done at the point itself
  await page.keyboard.press('Escape');
  await rightClick(page, { x: 620, y: 260 });
  for (const label of ['Copy coordinates', 'Center map here', 'Add marker here', 'Add text here', 'Measure from here', "What's here?"]) {
    await expect(item(page, label), 'the map menu offers ' + label).toHaveCount(1);
  }
  await expect(item(page, 'Zoom to fit'), 'and nothing of an object menu').toHaveCount(0);
});

test('a text is written in from its own menu and from Properties', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', at: { x: 400, y: 300 }, text: 'Draft' });
  const box = page.locator(`#map textarea[data-mb-text="${id}"]`);
  await tool(page, 'select');

  // "Edit text" puts the caret in the box on the map
  await rightClick(page, await hit(page, id));
  await item(page, 'Edit text').click();
  await expect(box).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' two');
  await expect.poll(async () => (await features(page))[0].text).toBe('Draft two');

  // and the Text field in Properties writes to the same words
  await page.locator('#propsBody #propText').fill('From the panel');
  await expect(box, 'the box on the map says what the panel says').toHaveValue('From the panel');
  await expect.poll(async () => (await features(page))[0].text).toBe('From the panel');
});

test('a click on an object with attributes lists them, and Select picks the one underneath', async ({ page }) => {
  await start(page);
  const lower = await addFeature(page, {
    type: 'polygon', points: [{ x: 300, y: 250 }, { x: 460, y: 250 }, { x: 460, y: 400 }, { x: 300, y: 400 }],
    name: 'Lower <b>pad</b>', attrs: { Pad: '39A', Status: 'Active' }
  });
  const upper = await addFeature(page, {
    type: 'polygon', points: [{ x: 380, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 460 }, { x: 380, y: 460 }],
    name: 'Upper pad', attrs: { Pad: '39B' }
  });
  await tool(page, 'select');

  await click(page, { x: 420, y: 350 }); // inside both of them
  await expect(identify(page)).toBeVisible();
  await expect(identify(page), 'the object in front, with its attributes').toContainText('39B');
  await expect(identify(page), 'and the one under it, named as it is named').toContainText('Lower <b>pad</b>');
  expect(await selected(page), 'the click picked the object in front').toMatchObject({ id: upper });

  // the one in front is the selection already, so only the other offers to be picked
  await expect(identify(page).locator('[data-select]')).toHaveCount(2);
  const offered = identify(page).locator('.btn-row:not([hidden]) [data-select]');
  await expect(offered, 'one of the two is the selection already').toHaveCount(1);
  await identify(page).locator('details.mb-ident:not([open]) summary').click(); // the entry under the one clicked opens closed
  await offered.click();
  expect(await selected(page), 'and the other is picked from here').toMatchObject({ id: lower });
});

test('a popup comes into view where it opens and closes on a click on the map', async ({ page }) => {
  await start(page);
  const shape = await addFeature(page, {
    type: 'polygon', points: [{ x: 300, y: 205 }, { x: 520, y: 205 }, { x: 520, y: 260 }, { x: 300, y: 260 }],
    name: 'High shape', attrs: { One: 'a', Two: 'b', Three: 'c', Four: 'd', Five: 'e' }
  });
  await tool(page, 'select');
  const before = await view(page);

  await click(page, { x: 400, y: 230 }); // near the top edge: the popup opens above the point and must be panned in
  await expect(identify(page)).toBeVisible();
  await still(page); // the pan that brings it into view
  const map = await page.locator('#map').boundingBox(), box = await page.locator('.mb-data-popup').boundingBox();
  expect(box.y, 'the popup is inside the map, not cut off above it').toBeGreaterThanOrEqual(map.y);
  expect(box.y + box.height).toBeLessThanOrEqual(map.y + map.height + 1);
  const after = await view(page);
  expect(after.lat, 'the map moved to make room for it').not.toBe(before.lat);

  await click(page, { x: 650, y: 480 }); // a click on the empty map dismisses it
  await expect(identify(page)).toHaveCount(0);
  expect(await selected(page), 'and lets the object go').toBe(null);
  expect((await features(page)).map(f => f.id), 'and the object itself is still there').toEqual([shape]);
});

test('a coordinate search goes to the point and a grid reference outlines its square', async ({ page }) => {
  await start(page);
  const title = page.locator('#map .mb-popup-title');
  await searchFor(page, '41.5062, -72.5321');
  await expect(pin(page), 'a pin at the point searched for').toHaveCount(1);
  await expect(title).toContainText('Coordinates');
  await still(page); // (an engine that eases to the place would be read mid-move)
  const v = await view(page);
  expect(Math.abs(v.lat - 41.5062) + Math.abs(v.lng + 72.5321), `the view is at ${v.lat}, ${v.lng}`).toBeLessThan(1e-6);
  expect(v.zoom, 'and close in').toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => MB.test.searchOutline()), 'a point has no square to outline').toBe(null);
  await page.locator('.mb-popup-actions [data-act="close"]').click();
  await expect(pin(page)).toHaveCount(0);
  await expect(title, 'the popup goes with the pin').toHaveCount(0);

  // an MGRS grid zone: zone 14 is 102 to 96 degrees west, band S is 32 to 40 degrees north
  await searchFor(page, '14S');
  await page.locator('#searchResults .result-item').first().click();
  await expect(pin(page)).toHaveCount(1);
  await expect(title).toHaveText('MGRS 14S');
  const ring = await page.evaluate(() => MB.test.searchOutline());
  expect(ring, 'the square is outlined on the map').toBeTruthy();
  expect(ring.length).toBe(4);
  expect(Math.min(...ring.map(p => p.lat))).toBeCloseTo(32, 6);
  expect(Math.max(...ring.map(p => p.lat))).toBeCloseTo(40, 6);
  expect(Math.min(...ring.map(p => p.lng))).toBeCloseTo(-102, 6);
  expect(Math.max(...ring.map(p => p.lng))).toBeCloseTo(-96, 6);
  await still(page);
  const z = await view(page);
  expect(z.lat > 32 && z.lat < 40 && z.lng > -102 && z.lng < -96, `the view is in the square: ${z.lat}, ${z.lng}`).toBe(true);

  // dismissed: the pin and the outline go together
  await page.locator('.mb-popup-actions [data-act="close"]').click();
  await expect(pin(page)).toHaveCount(0);
  expect(await page.evaluate(() => MB.test.searchOutline())).toBe(null);
});

test('an address search lists what the geocoder answered and opens the result with a pin', async ({ page }) => {
  await start(page);
  await routeGeocoder(page, [PLACE]);
  await searchFor(page, 'Mount Wilson');

  const result = page.locator('#searchResults .result-item');
  await expect(result).toHaveCount(1);
  await expect(result, 'the name the geocoder gave, as text').toHaveText(/Mount <b>Wilson<\/b>, Colorado/);
  await expect(result, 'with what kind of place it is').toContainText('peak');

  await result.click();
  await expect(pin(page)).toHaveCount(1);
  await expect(page.locator('.mb-popup-title')).toHaveText('Mount <b>Wilson</b>, Colorado');
  await still(page);
  const v = await view(page);
  expect(Math.abs(v.lat - 37.8392), `the view is at ${v.lat}, ${v.lng}`).toBeLessThan(0.02);
  expect(Math.abs(v.lng + 107.9906)).toBeLessThan(0.02);

  // nothing found: the box says so and the map stays where it is
  await routeGeocoder(page, []);
  await searchFor(page, 'nowhere at all');
  await expect(page.locator('#searchResults .result-item.empty')).toHaveText('No results');
  await still(page);
  expect(await view(page), 'nothing found: the map is left where it was').toEqual(v);
});

test('the address the app is opened at puts the map there: lat, lon and zoom, or a place to find', async ({ page }) => {
  // No start(): these open an address of their own, and the view must be the address's, not one a project restored.
  await blockOutside(page);
  await page.goto('/?lat=41&lon=-99&zoom=10');
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await expect.poll(() => view(page), { message: 'the place and zoom the address asked for' })
    .toMatchObject({ lat: 41, lng: -99, zoom: 10 });

  await page.goto('/?q=38.8895,-77.0353');
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await expect(pin(page), 'what ?q found, pinned on the map').toHaveCount(1);
  await still(page);
  const v = await view(page);
  expect(Math.abs(v.lat - 38.8895) + Math.abs(v.lng + 77.0353), `the view is at ${v.lat}, ${v.lng}`).toBeLessThan(1e-6);
});

/* TEMPORARY, with js/mapkit/pending.js and tests/e2e/pending.js: while the map engine is being replaced, the parts of
 * the app that draw on the map are not ported, and every route to one of them has to refuse out loud rather than
 * half-work. The toolbar's buttons are disabled; this case takes the other routes - every tool's letter key and the
 * map's own menu - and finds the Select tool still in hand, nothing added to the project, no dialog opened and no
 * error raised (guard(test) fails the case on one).
 *
 * It asks the running app which tools are still owed, so it has less to check as areas land and nothing to rewrite:
 * a tool that has been switched back on is checked by the cases that are about that tool. It goes with the lists. */
test('a tool this build has not ported is refused by its key and by the map menu, and draws nothing', async ({ page }) => {
  await start(page);
  const refused = name => page.evaluate(n => (window.MB.pendingWhy ? MB.pendingWhy('tool', n) : ''), name);
  const current = () => page.evaluate(() => MB.tools.current);

  // Every letter that arms a tool (js/ui.js: the key handler), and the icon picker's after them. A tool the app no
  // longer refuses is passed over here: the cases that are about that tool are where it is checked, so this one has
  // less to do as areas land and nothing to rewrite - and nothing at all left to check when the lists are empty and
  // it goes with them.

  const KEYS = { v: 'select', g: 'move', k: 'scale', m: 'marker', t: 'text', l: 'line', p: 'polygon',
    r: 'rectangle', c: 'circle', s: 'svg', n: 'annotate', d: 'measure-distance', a: 'measure-area' };
  for (const [key, name] of Object.entries(KEYS)) {
    const why = await refused(name);
    if (!why) continue;
    await page.keyboard.press(key);
    expect(await current(), `${key}: the tool in hand is left as it was`).toBe('select');
    await expect(page.locator('#mb-toast.show'), `${key}: the reason is on screen`).toHaveText(why);
  }
  // I opens the icon picker, whose button is switched off for the same reason: the dialog stays away.
  const iconWhy = await page.evaluate(() => (window.MB.pendingWhy ? MB.pendingWhy('sel', '#iconBtn') : ''));
  if (iconWhy) {
    await page.keyboard.press('i');
    await expect(page.locator('#iconDialog'), 'the picker is not opened').toBeHidden();
    await expect(page.locator('#mb-toast.show'), 'and the reason is on screen').toHaveText(iconWhy);
  }
  // Whatever a refused key might have left listening: the pointer crosses the map, and nothing throws or is drawn.
  await click(page, { x: 400, y: 300 });
  await page.mouse.move(460, 340);
  await page.mouse.move(520, 380);
  expect(await features(page), 'nothing has been added to the project').toEqual([]);
  expect(await current(), 'and Select is still the tool in hand').toBe('select');

  // The map's own menu: an item of an area still owed is shown disabled, with the reason as its title, and a click
  // on it adds nothing.
  for (const [label, name] of [['Add marker here', 'marker'], ['Add text here', 'text'],
    ['Measure from here', 'measure-distance']]) {
    const why = await refused(name);
    if (!why) continue;
    await rightClick(page, { x: 420, y: 300 });
    const li = item(page, label);
    await expect(li, `${label} is switched off`).toHaveClass(/disabled/);
    await expect(li, `${label} says why`).toHaveAttribute('title', why);
    await li.click();
    await page.keyboard.press('Escape');
    await expect(menu(page), 'the menu is away again').toBeHidden();
    expect(await features(page), `${label} added nothing`).toEqual([]);
    expect(await current(), `${label} left Select in hand`).toBe('select');
  }
});
