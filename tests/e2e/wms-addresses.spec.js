// WMS tile addresses: the pinned ones, and the app's own address work (js/tiles.js, MB.tileAddress) held to them
// character for character.
//
// A WMS server is asked for a picture of a box of ground, not for a tile by its column and row, so the address
// carries that box as four floating-point numbers - and an offline area is kept under the whole address. A box whose
// last digit differs is a tile a downloaded area no longer answers for, and comparing a box to a tolerance cannot see
// that, so everything here is compared as text.
//
// The browser's JavaScript engine has a say in those last digits: Math.exp, Math.atan, Math.log and Math.sin are not
// pinned by the language at all, and V8's became correctly rounded at some version between Chromium 130 and 159 - a
// browser update has already moved about 13% of web-mercator boxes. The file holds the correctly rounded answers.
//
// The file was recorded tile by tile from the map library the app had before this one. It is never
// written again: it is the witness to the addresses every area already downloaded is kept under.
// (tests/offline.test.js checks the same file on any machine, browser or not, whatever its JavaScript engine rounds
// like, given four functions worked out to the last digit - tests/exactmath.js.)
// (Run with: npm run e2e.)
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { guard, start, still } = require('./support/app');

guard(test);

const DIR = path.join(__dirname, '..', 'fixtures', 'tiles');
const pinnedFile = () => JSON.parse(fs.readFileSync(path.join(DIR, 'wms-engine.json'), 'utf8'));

// One WMS base map in each of the two projections.
const WMS = { type: 'wms', format: 'image/png', version: '1.1.1', maxZoom: 24, tileSize: 256, subdomains: 'abc', attribution: 'WMS fixture', key: '' };
const P = (id, o) => Object.assign({ id, name: id, url: 'https://wms.example.com/geoserver/wms' }, WMS, o);
const PROVIDERS = [
  P('m111', { layers: 'test:roads' }),
  P('g130', { crs: 'EPSG:4326', layers: 'test:places', version: '1.3.0' })
];

// What this adds to the node test of the same file (tests/offline.test.js) is the JavaScript engine actually running
// the page: if a browser update ever moves those last digits again, this is what says so.
test('every pinned WMS address is still the one the app works out, character for character', async ({ page }) => {
  await start(page, { tiles: true });
  const pinned = pinnedFile();
  expect(await page.evaluate(() => MB.tileAddress.retina()), 'at the density it was recorded at').toBe(!!pinned.retina);
  const wrong = await page.evaluate(([tiles, cases]) => {
    const out = [];
    for (const c of cases) {
      c.urls.forEach((want, i) => {
        const [x, y, z] = tiles[i];
        let got;
        try { got = MB.tileAddress.urlsAt(JSON.parse(JSON.stringify(c.spec)), x, y, z)[0]; } catch (e) { got = 'THROWS ' + e.message; }
        if (got !== want && out.length < 4) out.push({ name: c.name, x, y, z, want, got });
      });
    }
    return out;
  }, [pinned.tiles, pinned.cases]);
  expect(wrong, 'every address is the one pinned when this was written').toEqual([]);
});

// The map itself asking a server for pictures, at views other than the one the older pinned file happens to hold.
const VIEWS = [
  { lat: -33.8688, lng: 151.2093, zoom: 10 },   // Sydney
  { lat: 18.4655, lng: -66.1057, zoom: 14 },    // San Juan
  { lat: 35.6762, lng: 139.6503, zoom: 12 },    // Tokyo
  { lat: 40.7128, lng: -74.006, zoom: 13 },     // New York, one level off the pinned view
  { lat: 64.1466, lng: -21.9426, zoom: 9 },     // Reykjavik
  { lat: -54.8, lng: -68.3, zoom: 7 }           // Ushuaia
];

test('a download of the view holds every WMS address the map really requests, at views of every kind', async ({ page }) => {
  test.setTimeout(300000);
  await start(page, { tiles: true });
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);
  const seen = [];
  page.on('request', r => { if (!/^https?:\/\/localhost(:\d+)?\//.test(r.url())) seen.push(r.url()); });

  for (const [id, mark] of [['m111', 'layers=test%3Aroads'], ['g130', 'layers=test%3Aplaces']]) {
    // The base map comes up over none of the views: tiles already loaded are not asked for a second time.
    await page.evaluate(() => MB.test.setView(0, 0, 12));
    await page.evaluate(k => MB.setBasemap(k), 'custom:' + id);
    await still(page);
    for (const v of VIEWS) {
      const at = seen.length; // each view is far from the last, so every tile of it is a new request
      await page.evaluate(s => MB.test.setView(s.lat, s.lng, s.zoom), v);
      await still(page);
      const asked = () => Array.from(new Set(seen.slice(at).filter(u => u.includes(mark))));
      const where = `${id} at ${v.lat},${v.lng} zoom ${v.zoom}`;
      await expect.poll(() => asked().length, where + ': the map asked for the view\'s tiles').toBeGreaterThan(3);
      const stored = await page.evaluate(z => MB.test.offlineUrls(z, z), v.zoom);
      expect(stored.length, where + ': the download has tiles to store').toBeGreaterThan(3);
      expect(asked().filter(u => !stored.includes(u)), where + ': every address the map asked for was downloaded').toEqual([]);
    }
  }
});

// The pixel density is read once, when the app starts. A screen
// that changes under a running page (the browser's own zoom, a window dragged onto a denser screen) must not move the
// addresses, or nothing already downloaded would be found again until the page was reloaded.
test('a pixel density that changes while the app is running does not move a single address', async ({ page }) => {
  await start(page, { tiles: true });
  const before = await page.evaluate(() => ({ dpr: window.devicePixelRatio, retina: MB.tileAddress.retina() }));
  await page.evaluate(() => MB.setBasemap('cartoLight')); // {r} in its address: @2x on a dense screen
  await still(page);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await still(page);
  const was = await page.evaluate(() => {
    const t = MB.test.tileCover(40.7128, -74.006);
    return { url: MB.test.tileUrls(t.x, t.y)[0], stored: MB.test.offlineUrls(12, 12), recorded: MB.offline.addressing('cartoLight').retina };
  });
  expect(was.stored, 'the download holds the tile the map is drawing').toContain(was.url);

  // the screen changes under the running page
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: before.dpr > 1 ? 1 : 1.25, mobile: false });
  await page.evaluate(() => MB.setBasemap('cartoLight'));
  await still(page);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await still(page);
  const now = await page.evaluate(() => {
    const t = MB.test.tileCover(40.7128, -74.006);
    return { dpr: window.devicePixelRatio, retina: MB.tileAddress.retina(), url: MB.test.tileUrls(t.x, t.y)[0], stored: MB.test.offlineUrls(12, 12), recorded: MB.offline.addressing('cartoLight').retina };
  });
  expect(now.dpr, 'the screen really changed').not.toBe(before.dpr);
  expect(now.retina, 'the density the addresses are worked out at did not').toBe(before.retina);
  expect(now.url, 'the map draws the same tile').toBe(was.url);
  expect(now.stored, 'a download still holds it').toContain(now.url);
  expect(now.recorded, 'and an area records the density the addresses were worked out at').toBe(was.recorded);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
});
