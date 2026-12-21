// Tile addresses in a real browser: every base map - the built-in ones and one custom provider per way an address
// can be built - must ask for exactly the addresses it has always asked for. A changed address loses a user's
// downloaded offline areas, which are kept under the address they were fetched with, so the addresses are pinned
// tile by tile (tests/fixtures/tiles/urls.json), checked against the requests the page really makes, and checked
// against what an offline download would store. (Run with: npm run e2e; GENGIS_UPDATE_FIXTURES=1 rewrites the
// pinned files instead of comparing with them.)
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { guard, start, still } = require('./support/app');

guard(test);

const DIR = path.join(__dirname, '..', 'fixtures', 'tiles');
const UPDATE = !!process.env.GENGIS_UPDATE_FIXTURES;
const readJson = f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const readJsonOr = (f, dflt) => (fs.existsSync(path.join(DIR, f)) ? readJson(f) : dflt);
const writeJson = (f, data) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(data, null, 2) + '\n');

const PROVIDERS = readJson('providers.json').providers;
const XMLS = fs.readdirSync(path.join(DIR, 'mapsources')).filter(f => f.endsWith('.xml')).sort();
const xmlOf = f => fs.readFileSync(path.join(DIR, 'mapsources', f), 'utf8');

// Three tiles: a wide view, a city at a middling zoom, and a close view in the southern and eastern hemisphere.
const SPOTS = [{ zoom: 3, lat: 10, lng: 20 }, { zoom: 12, lat: 40.7128, lng: -74.006 }, { zoom: 17, lat: -33.8688, lng: 151.2093 }];
const NY = SPOTS[1];

// The providers above, put in place of whatever this browser has. (Nothing is fetched from them: every request the
// page makes is answered with a 1x1 image or blocked.)
async function useFixtureProviders(page) {
  await page.evaluate(ps => { MB.settings.providers = ps; MB.saveSettings(); }, PROVIDERS);
}
// Which pinned list this run belongs to: the same addresses are asked for again on a high-density screen, where
// {r} providers ask for @2x tiles.
const density = page => page.evaluate(() => (window.devicePixelRatio > 1 ? 'dpr2' : 'dpr1'));

// Every address the page asked for outside itself, from the mark onwards - which is every tile it asked for, and
// nothing else: a spec blocks or answers all of those and asks for nothing else. Aborted requests count too: the
// question is what the map asked for, not what came back.
function watchRequests(page) {
  const seen = [];
  page.on('request', r => { if (!/^https?:\/\/localhost(:\d+)?\//.test(r.url())) seen.push(r.url()); });
  return { mark: () => seen.length, since: at => seen.slice(at) };
}

// The base map put in place, the map put at a whole zoom over a point, and the tile of the base map's own grid that
// covers that point with the addresses it is asked for by.
async function tileAt(page, key, spot) {
  await page.evaluate(k => MB.setBasemap(k), key);
  // a base map the app cannot build falls back to the default, and every address below would then be that one's
  expect(await page.evaluate(() => MB.state.basemap), 'the base map asked for is the one in use').toBe(key);
  // A base map whose zoom range is narrower than the view's zoom pulls the map into its range, and that zoom is
  // animated: until it has arrived, the map takes no new view at all.
  await still(page);
  await page.evaluate(s => MB.test.setView(s.lat, s.lng, s.zoom), spot);
  await still(page);
  return page.evaluate(s => {
    const tile = MB.test.tileCover(s.lat, s.lng); // null: this zoom is outside the provider's range, so no tiles
    return { zoom: s.zoom, zoomAt: MB.test.view().zoom, tile, urls: tile ? MB.test.tileUrls(tile.x, tile.y) : [] };
  }, spot);
}

test('every base map asks for the tile addresses it has always asked for', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const keys = (await page.evaluate(() => Object.keys(MB.basemaps))).concat(PROVIDERS.map(p => 'custom:' + p.id));
  const dpr = await density(page);
  const pinned = readJsonOr('urls.json', {});
  const want = pinned[dpr] || {};
  const got = {};

  for (const key of keys) {
    got[key] = [];
    for (const spot of SPOTS) got[key].push(await tileAt(page, key, spot));
    if (!UPDATE) expect(got[key], `${key} (${dpr}) asks for the addresses it always has`).toEqual(want[key]);
  }

  if (UPDATE) { writeJson('urls.json', Object.assign(readJsonOr('urls.json', {}), { [dpr]: got })); return; }
  expect(Object.keys(want).sort(), 'every base map the app offers has pinned addresses').toEqual(Object.keys(got).sort());
});

test('the addresses the page really requests are the pinned ones', async ({ page }) => {
  test.skip(UPDATE, 'the addresses are being written, not checked');
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);
  const dpr = await density(page);
  const pinned = readJsonOr('urls.json', {})[dpr] || {};

  // One base map of each kind: plain tiles, a key in the address, 512 px tiles, @2x tiles, a quadkey, WMS, blended.
  for (const key of ['osm', 'custom:letters', 'custom:keyed', 'custom:big512', 'custom:retina', 'custom:quad', 'custom:wms130', 'custom:blend']) {
    const at = watch.mark();
    const here = await tileAt(page, key, NY);
    expect(here, `${key}: the center tile's addresses`).toEqual((pinned[key] || [])[1]);
    // the center tile is in the middle of the view, so the map always asks for it
    for (const url of here.urls) {
      await expect.poll(() => watch.since(at), `${key} really requested ${url}`).toContain(url);
    }
  }
});

test('a provider asks for nothing outside its zoom range or its coverage area', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);

  // Its range is 6-14, so the map cannot leave it either: asked for zoom 3 it stops at 6, and for 17 at 14. Both of
  // those views are outside the area the provider covers, so it is asked for nothing at all there.
  const away = watch.mark();
  const wide = await tileAt(page, 'custom:bounded', SPOTS[0]);
  expect(wide.zoomAt, 'the map stops at the lowest zoom the provider has').toBe(6);
  const close = await tileAt(page, 'custom:bounded', SPOTS[2]);
  expect(close.zoomAt, 'and at the highest').toBe(14);
  expect(watch.since(away).filter(u => u.includes('/zone/')), 'nothing outside the coverage area').toEqual([]);

  // Inside it, the tiles of the view are asked for.
  const here = watch.mark();
  const inside = await tileAt(page, 'custom:bounded', NY);
  for (const url of inside.urls) {
    await expect.poll(() => watch.since(here), 'inside the area its tiles are asked for').toContain(url);
  }
});

// The addresses the map asks for, for the view as it stands: the base map is put on again, so that what it asks
// for is asked for after the view has settled and nothing from an earlier view is counted.
async function requestedForView(page, watch, key) {
  const at = watch.mark();
  await page.evaluate(k => MB.setBasemap(k), key);
  await still(page);
  await expect.poll(() => watch.since(at).length, 'the map asked for the view\'s tiles').toBeGreaterThan(3);
  return () => watch.since(at);
}

test('an offline download of the view covers the addresses the map then asks for', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);
  await tileAt(page, 'custom:letters', NY);
  const asked = await requestedForView(page, watch, 'custom:letters');
  const stored = await page.evaluate(z => MB.test.offlineUrls(z, z), NY.zoom);
  expect(stored.length, 'the download has tiles to store').toBeGreaterThan(3);
  expect(stored, 'every address the map asked for was downloaded').toEqual(expect.arrayContaining(asked()));
});

test('an offline download of a 512 px provider covers the addresses that provider asks for', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);
  await tileAt(page, 'custom:big512', NY);
  const asked = await requestedForView(page, watch, 'custom:big512');
  const stored = await page.evaluate(z => MB.test.offlineUrls(z, z), NY.zoom);
  expect(stored.length, 'the download has tiles to store').toBeGreaterThan(3);

  // Everything above is set-up and fails this test for real; only the assertion below is the known bug: a 512 px
  // provider's tiles are addressed one zoom level down (four 256 px tiles in one), and the download counts its
  // tiles on the 256 px grid while labeling them with the lower level - so it stores addresses that do not exist
  // and never the ones the map asks for. A user who downloads an area on MapTiler Streets or either Mapbox preset
  // gets a blank map offline. Fix that in js/offline.js and this test reports "expected to fail, but passed".
  test.fail(true, 'an offline area for a 512 px provider stores the wrong tiles (js/offline.js, tileUrl)');
  expect(stored, 'every address the map asked for was downloaded').toEqual(expect.arrayContaining(asked()));
});

test('an offline download one level deeper covers the addresses the map asks for when it zooms in', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);
  await tileAt(page, 'custom:letters', NY);
  const stored = await page.evaluate(z => MB.test.offlineUrls(z + 1, z + 1), NY.zoom);
  expect(stored.length, 'the download has tiles to store').toBeGreaterThan(3);
  const at = watch.mark();
  await page.evaluate(s => MB.test.setView(s.lat, s.lng, s.zoom + 1), NY);
  await still(page);
  await expect.poll(() => watch.since(at).length, 'the map asked for the deeper level').toBeGreaterThan(3);
  expect(stored, 'every address the map asked for was downloaded').toEqual(expect.arrayContaining(watch.since(at)));
});

test('an offline download one level deeper covers the addresses a TMS provider asks for', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const watch = watchRequests(page);
  await tileAt(page, 'custom:tms', NY);
  const stored = await page.evaluate(z => MB.test.offlineUrls(z + 1, z + 1), NY.zoom);
  expect(stored.length, 'the download has tiles to store').toBeGreaterThan(3);
  const at = watch.mark();
  await page.evaluate(s => MB.test.setView(s.lat, s.lng, s.zoom + 1), NY);
  await still(page);
  await expect.poll(() => watch.since(at).length, 'the map asked for the deeper level').toBeGreaterThan(3);

  // Everything above is set-up and fails this test for real; only the assertion below is the known bug: a provider
  // whose rows are counted from the south ({-y} or TMS) has its row flipped against the level the map is looking
  // at, not the level being addressed, so every address for any other level names the wrong row. It is wrong for a
  // download that reaches deeper than the view (the zoom sliders in the download dialog), for the same area
  // re-downloaded from another zoom, for deleting an area, and for the next-level prefetch (js/tiles.js). A user
  // sees missing or wrong tiles offline. Fix that in js/offline.js and this test reports "expected to fail, but
  // passed".
  test.fail(true, 'tile rows counted from the south are flipped at the view\'s zoom, not the tile\'s (js/offline.js, tileUrl)');
  expect(stored, 'every address the map asked for was downloaded').toEqual(expect.arrayContaining(watch.since(at)));
});

test('a CARTO key and its label option change the addresses asked for', async ({ page }) => {
  await start(page, { tiles: true });
  const watch = watchRequests(page);
  const labeled = await tileAt(page, 'cartoVoyager', NY);
  expect(labeled.urls[0], 'with no key and no choice made: the plain labeled style').toContain('/rastertiles/voyager/');
  expect(labeled.urls[0], 'and no key').not.toContain('key=');

  // the key and the choice are kept per device (Map & search APIs), not in the project
  await page.evaluate(() => { MB.settings.keys.carto = 'a b&c'; MB.settings.keys.cartoLabels = 'labels_under'; MB.saveSettings(); });
  const at = watch.mark();
  const under = await tileAt(page, 'cartoVoyager', NY);
  expect(under.urls[0]).toContain('/rastertiles/voyager_labels_under/');
  expect(under.urls[0], 'the key is sent, encoded').toContain('key=a%20b%26c');
  await expect.poll(() => watch.since(at), 'and that is the address the map asks for').toContain(under.urls[0]);

  await page.evaluate(() => { MB.settings.keys.cartoLabels = 'nolabels'; MB.saveSettings(); });
  const plain = await tileAt(page, 'cartoLight', NY);
  expect(plain.urls[0], 'the choice follows to the other CARTO maps').toContain('/rastertiles/light_nolabels/');
});

test('an ATAK map source file adds a provider, and the same file again updates it', async ({ page }) => {
  await start(page, { tiles: true });
  const xml = xmlOf('tiles-quadkey.xml');
  const added = await page.evaluate(t => MB.mapSources.importFiles([new File([t], 'fixture.xml', { type: 'application/xml' })]), xml);
  expect(added, 'one source added, and it is waiting for a key').toMatchObject({ added: 1, updated: 0, skipped: [], needKey: ['Fixture Aerial (quadkey)'] });
  expect(await page.evaluate(() => MB.settings.providers.map(p => p.name))).toEqual(['Fixture Aerial (quadkey)']);
  // it needs a key, so the summary is a dialog that says which source does
  await expect(page.locator('#mapImportDialog'), 'the summary says what was imported').toContainText('Fixture Aerial (quadkey)');
  await page.locator('#mapImportDialog .btn[data-act="close"]').click();

  // the same source again: the one that is there is updated, and no second copy appears
  const again = await page.evaluate(t => MB.mapSources.importFiles([new File([t], 'fixture.xml', { type: 'application/xml' })]), xml);
  expect(again).toMatchObject({ added: 0, updated: 1 });
  expect(await page.evaluate(() => MB.settings.providers.length), 'still one provider').toBe(1);

  // and a file that is no map source is left out, with the reason
  const bad = await page.evaluate(() => MB.mapSources.importFiles([new File(['<nope/>'], 'bad.xml', { type: 'application/xml' })]));
  expect(bad.added + bad.updated).toBe(0);
  expect(bad.skipped[0]).toMatchObject({ name: 'bad.xml' });
  expect(bad.skipped[0].why, 'the reason it was left out').toContain('not a MOBAC map source');
});

test('the credits name the base map, as text and as links, and nothing else', async ({ page }) => {
  await start(page, { tiles: true });
  await useFixtureProviders(page);
  const credits = page.locator('[data-mb="credits"]');

  await page.evaluate(() => MB.setBasemap('osm'));
  await expect(credits, 'the built-in base map\'s own credit').toContainText('OpenStreetMap');
  await expect(credits.locator('a[href="https://www.openstreetmap.org/copyright"]'), 'with its link').toHaveCount(1);

  await page.evaluate(() => MB.setBasemap('custom:letters'));
  await expect(credits).toContainText('Example plain tiles (test fixture)');
  await expect(credits).not.toContainText('OpenStreetMap');

  // A provider's credit is the user's own text and may hold markup: links survive, anything else is left as text.
  await page.evaluate(() => {
    MB.settings.providers = MB.settings.providers.concat([{
      id: 'credit', name: 'Credit test', type: 'xyz', url: 'https://tiles.example.com/credit/{z}/{x}/{y}.png',
      attribution: '<a href="https://example.com/terms">Terms</a> <script>window.pwned = 1;</script><b onclick="alert(1)">bold</b>', key: '', maxZoom: 19
    }]);
    MB.saveSettings();
    MB.setBasemap('custom:credit');
  });
  await expect(credits.locator('a[href="https://example.com/terms"]')).toHaveCount(1);
  await expect(credits, 'the markup around the text is gone, the text stays').toContainText('bold');
  expect(await credits.locator('script').count(), 'no script of the credit\'s own').toBe(0);
  expect(await page.evaluate(() => window.pwned), 'and none ran').toBe(undefined);
});

test('an imported ATAK map source becomes the provider it always did', async ({ page }) => {
  await start(page, { tiles: true });
  const pinned = readJsonOr('atak-providers.json', {});
  const got = {};
  for (const name of XMLS) got[name] = await page.evaluate(xml => MB.mapSources.parseSource(xml), xmlOf(name));
  if (UPDATE) { writeJson('atak-providers.json', got); return; }
  expect(got, 'every map source reads as it always has').toEqual(pinned);

  // And an imported source is a base map like any other: it asks for the addresses it was imported with.
  const names = Object.keys(got);
  await page.evaluate(ps => {
    MB.settings.providers = Object.keys(ps).map((name, i) => Object.assign({ id: 'atak' + i, key: '' }, ps[name].p));
    MB.saveSettings();
  }, got);
  const watch = watchRequests(page);
  for (let i = 0; i < names.length; i++) {
    const at = watch.mark();
    const here = await tileAt(page, 'custom:atak' + i, NY);
    // a blended source asks once per sublayer that covers this zoom, any other source once
    expect(here.urls.length, `${names[i]} has an address for the tile`).toBe(got[names[i]].p.type === 'multi' ? got[names[i]].p.sublayers.length : 1);
    for (const url of here.urls) {
      await expect.poll(() => watch.since(at), `${names[i]} really asks for ${url}`).toContain(url);
    }
  }
});
