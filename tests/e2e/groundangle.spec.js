// What lies on the ground and what stands up, when the map is turned and tilted.
//
// A text, a pinned image, an icon marker and the heading of an aircraft, a vessel or a track craft lie on the
// ground: their angle is against north, so what is drawn turns as the map turns, like a paper map. A pin, the name
// and measurement labels, tips, popups and handles stand up on the screen and are drawn the same way at every
// bearing. Tilted, everything drawn as a marker stays an upright billboard; only shapes and ground pictures lie
// down. The angle an object holds - what Properties shows and what a project file keeps - is against north and
// never changes with the camera.
//
// The drawn angle is asked of MB.test.shownAngle, which answers what is really on the screen (js/testhooks.js).
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still, selected } = require('./support/app');

guard(test);

const RECEIVER = '/__e2e/aircraft.json';
// One aircraft, reported over and over at the same place, on a track of 90 degrees.
const AIRCRAFT = [{ hex: 'a1b2c3', flight: 'TURN1', lat: 40.005, lon: -100.02, alt_baro: 35000, gs: 450, track: 90, category: 'A5', seen: 0, seen_pos: 0 }];

// The scene: one of each kind, well apart, at a known angle of its own.
async function scene(page) {
  await start(page);
  await page.evaluate(() => MB.test.setView(40, -100, 13));
  await still(page);
  return page.evaluate(() => {
    const ll = (x, y) => { const p = MB.test.toLatLng(x, y); return [p.lat, p.lng]; };
    const style = extra => Object.assign(MB.deepClone(MB.currentStyle), extra);
    const text = MB.restoreFeature({ type: 'text', latlng: ll(320, 220), text: 'TURNED', rotation: 30,
      style: style({ textSize: 18 }) });
    const icon = MB.restoreFeature({ type: 'marker', latlng: ll(560, 220),
      style: style({ markerShape: 'icon', markerIcon: 'plane', markerSize: 40 }) });
    MB.setRotation(icon, 45);
    const pin = MB.restoreFeature({ type: 'marker', latlng: ll(760, 220), style: style({ markerShape: 'pin' }) });
    MB.commit('add');
    return { text: text.mb.id, icon: icon.mb.id, pin: pin.mb.id };
  });
}

// The icon marker's drawing arrives with the icon set, a moment after the object: everything below is about how
// what is drawn is turned, so there has to be something drawn first.
async function drawn(page, ids) {
  await expect.poll(() => page.evaluate(i => MB.test.shownAngle(i), ids.icon),
    { message: 'the icon marker is drawn' }).not.toBeNull();
}

const camera = (page, bearing, pitch) => page.evaluate(([b, p]) => MB.test.setCamera(b, p), [bearing, pitch]);
const shown = (page, id) => page.evaluate(i => MB.test.shownAngle(i), id);
const own = (page, id) => page.evaluate(i => MB.test.angle(i), id);
// A click where the object is drawn, and what the app picked there.
async function clickOn(page, id) {
  const at = await page.evaluate(i => MB.test.hitPoint(i), id);
  expect(at, 'the object is drawn somewhere on the map').not.toBeNull();
  const box = await page.locator('#map').boundingBox();
  await page.mouse.click(box.x + at.x, box.y + at.y);
  const picked = await selected(page);
  return picked && picked.id;
}

test('a text and an icon marker turn with the map, and a pin stands up at every bearing', async ({ page }) => {
  const ids = await scene(page);
  await drawn(page, ids);
  expect(await shown(page, ids.text), 'north up: the angle the text was given').toBeCloseTo(30, 0);
  expect(await shown(page, ids.icon), 'and the icon\'s own').toBeCloseTo(45, 0);
  expect(await shown(page, ids.pin), 'a pin stands upright').toBeCloseTo(0, 0);

  for (const bearing of [40, 180, 300]) {
    await camera(page, bearing, 0);
    await still(page);
    expect(await shown(page, ids.text), `the text lies on the ground at bearing ${bearing}`).toBeCloseTo((30 - bearing + 360) % 360, 0);
    expect(await shown(page, ids.icon), `and so does the icon at ${bearing}`).toBeCloseTo((45 - bearing + 360) % 360, 0);
    expect(await shown(page, ids.pin), `the pin stands up at ${bearing}`).toBeCloseTo(0, 0);
    expect(await own(page, ids.text), 'and the angle the object holds is against north, whatever the camera does').toBe(30);
    expect(await own(page, ids.icon)).toBe(45);
  }
});

test('a tilted map leaves them standing up, turned but not laid down', async ({ page }) => {
  const ids = await scene(page);
  await drawn(page, ids);
  await camera(page, 40, 50);
  await still(page);
  // The same angle as flat at this bearing: a marker is a billboard, so tilting changes nothing about how it is
  // turned (only shapes and pictures on the ground are foreshortened).
  expect(await shown(page, ids.text)).toBeCloseTo((30 - 40 + 360) % 360, 0);
  expect(await shown(page, ids.icon)).toBeCloseTo((45 - 40 + 360) % 360, 0);
  expect(await shown(page, ids.pin)).toBeCloseTo(0, 0);
});

test('a click lands on what is drawn, however the map is turned', async ({ page }) => {
  const ids = await scene(page);
  await drawn(page, ids);
  for (const [bearing, pitch] of [[0, 0], [40, 0], [180, 0], [40, 50]]) {
    await camera(page, bearing, pitch);
    await still(page);
    for (const kind of ['text', 'icon', 'pin']) {
      expect(await clickOn(page, ids[kind]), `the ${kind} is picked at bearing ${bearing}, pitch ${pitch}`).toBe(ids[kind]);
    }
  }
});

test('a text being written in holds still under the keyboard, and lies back down when it is left', async ({ page }) => {
  const ids = await scene(page);
  await camera(page, 60, 0);
  await still(page);
  expect(await shown(page, ids.text), 'turned with the map to begin with').toBeCloseTo((30 - 60 + 360) % 360, 0);

  expect(await page.evaluate(i => MB.test.focusText(i), ids.text), 'the box has the keyboard').toBe(true);
  expect(await shown(page, ids.text), 'and it is drawn at its own angle alone while it is written in').toBeCloseTo(30, 0);

  await page.evaluate(() => { const el = document.activeElement; if (el) el.blur(); });
  await page.waitForTimeout(50);
  expect(await shown(page, ids.text), 'left again, it lies back down on the ground').toBeCloseTo((30 - 60 + 360) % 360, 0);
});

test('an aircraft points along its track at every bearing', async ({ page }) => {
  await start(page);
  const url = new URL(page.url()).origin + RECEIVER;
  await page.route(url, route => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ now: Date.now() / 1000, aircraft: AIRCRAFT }) }));
  await page.evaluate(() => MB.test.setView(40, -100, 11));
  await page.locator('.tabs button[data-tab="data"]').click();
  const item = page.locator('[data-adsb="dump1090"]');
  await item.locator('.adsb-url').fill(url);
  await item.locator('.adsb-url').press('Enter');
  const craft = page.locator('#map .mb-ac .mb-ac-rot').first();
  await expect(craft).toBeVisible();

  // The inline angle is the track over the ground, written as it always was; the map's turn is the stylesheet's
  // own rotation of everything that lies on the ground, so the two together point the aircraft along its track.
  expect(await craft.evaluate(el => el.style.transform), 'the track from the report').toBe('rotate(90deg)');
  for (const bearing of [0, 40, 180]) {
    await camera(page, bearing, 0);
    await still(page);
    const drawn = await craft.evaluate(el => {
      const r = getComputedStyle(el).rotate;
      const own = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      const deg = Math.atan2(own.b, own.a) * 180 / Math.PI + (r && r !== 'none' ? parseFloat(r) : 0);
      return ((deg % 360) + 360) % 360;
    });
    expect(drawn, `drawn along its track at bearing ${bearing}`).toBeCloseTo((90 - bearing + 360) % 360, 0);
  }
});
