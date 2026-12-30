// A blended base map: several tile sources drawn over one another, each at its own alpha
// (a MOBAC <customMultiLayerMapSource>, and the ATAK files that carry one).
//
// What it owes: the pictures of every sublayer that reaches this level, composed in order; each fetched as an image,
// which is the only kind of request the service worker caches, so an offline area and the rolling cache answer for
// one of these as for any other base map; and nothing of a provider - its address, its key - anywhere the engine can
// hold, log or report it. The addresses themselves are pinned with every other base map's (tests/e2e/tiles.spec.js);
// this is about what becomes of them.
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, still, addFeature } = require('./support/app');

guard(test);

// Two tiles of flat color, so what the blending made of them can be read off one pixel.
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// A blended provider of two sublayers, each with a key in its address, over a tile server that answers them in two
// colors and writes down what it was asked for.
async function blendedMap(page, opts) {
  opts = opts || {};
  const asked = [];
  const dest = [];
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), async route => {
    const r = route.request(), u = r.url();
    asked.push(u);
    dest.push(r.resourceType());
    if (opts.failOver && u.includes('/over/')) return route.abort();
    // (slowly: the map is drawn many times while the answer is on its way)
    if (opts.missing && opts.missing(u)) await new Promise(done => setTimeout(done, 300));
    if (opts.missing && opts.missing(u)) return route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
    if (!/\.png/.test(u)) return route.abort();
    return route.fulfill({
      status: 200, contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
      body: Buffer.from(u.includes('/over/') ? BLUE : RED, 'base64')
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  if (opts.retryMs) await page.evaluate(ms => { MB.kit.baseMapProtocol.retryMs = ms; }, opts.retryMs);
  await page.evaluate(() => {
    MB.settings.providers = [{
      id: 'bl', name: 'Blend', type: 'multi', key: '', maxZoom: 18, tileSize: 256, format: 'image/png',
      url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', attribution: 'Blend fixture', alphas: [1, 0.5],
      sublayers: [
        { type: 'xyz', url: 'https://tiles.example.com/under/{z}/{x}/{y}.png?key=SECRETUNDER', subdomains: 'abc', minZoom: 0, maxZoom: 18, tileSize: 256 },
        { type: 'xyz', url: 'https://tiles.example.com/over/{z}/{x}/{y}.png?key=SECRETOVER', subdomains: 'abc', minZoom: 0, maxZoom: 18, tileSize: 256 }
      ]
    }];
    MB.saveSettings();
    MB.setBasemap('custom:bl');
  });
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await still(page);
  await expect.poll(() => asked.filter(u => u.includes('/under/')).length, 'its tiles were asked for').toBeGreaterThan(0);
  return { asked, dest };
}

test('a blended base map is drawn as its sublayers over one another', async ({ page }) => {
  const { asked, dest } = await blendedMap(page);
  expect(asked.some(u => u.includes('/under/')), 'the lower sublayer was fetched').toBe(true);
  expect(asked.some(u => u.includes('/over/')), 'and the one over it').toBe(true);
  // as images, which is the only kind of request the service worker caches (sw.js) - so an offline area holds them
  expect(new Set(dest.filter((d, i) => /\.png/.test(asked[i])))).toEqual(new Set(['image']));

  expect(await page.evaluate(() => MB.test.ready()), 'the base map is on the map').toBe(true);
  const middle = await page.evaluate(() => { const s = MB.test.size(); return MB.test.mapPixel(s.x / 2, s.y / 2); });
  // red underneath with blue at half over it: both show, and neither is the whole of it
  expect(middle[0], 'the lower sublayer shows through').toBeGreaterThan(60);
  expect(middle[2], 'and the one over it is on top of it').toBeGreaterThan(60);
  expect(middle[1], 'and nothing else is in it').toBeLessThan(60);
});

test('nothing of a blended source reaches the engine: not an address, not a key', async ({ page }) => {
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e && e.message)));
  await blendedMap(page);
  const told = await page.evaluate(() => MB.test.baseMapTold());
  expect(told.length, 'the base map told the engine something').toBeGreaterThan(0);
  for (const s of told) {
    expect(s, 'no provider address').not.toContain('tiles.example.com');
    expect(s, 'no key').not.toContain('SECRET');
    expect(s, 'an address of the app\'s own, and nothing else').toContain('gengis://t/');
  }
  expect(errors.join(' '), 'and nothing was logged with a key in it').not.toContain('SECRET');
});

test('a sublayer that will not load leaves the rest of the tile drawn', async ({ page }) => {
  await blendedMap(page, { failOver: true });
  const middle = await page.evaluate(() => { const s = MB.test.size(); return MB.test.mapPixel(s.x / 2, s.y / 2); });
  expect(middle[0], 'the sublayer that loaded is drawn').toBeGreaterThan(60);
  expect(middle[2], 'and the one that did not is simply not there').toBeLessThan(60);
});

// A regional overlay has nothing past its edge, and answers 404 there for ever. Each tile short of it is asked for
// twice more, in case the overlay was only down for a moment, and then left alone - and the map is there throughout:
// asking the engine for the whole view again made it draw a tile that had failed, which it cannot, and there was
// nothing on the map, the project included, until that tile was answered.
test('an overlay with nothing for part of the view does not have the view asked for again and again', async ({ page }) => {
  const column = u => +(/\/\d+\/(\d+)\/\d+\.png/.exec(u) || [])[1];
  const { asked } = await blendedMap(page, {
    retryMs: [100, 200], // (4 and 12 seconds in the app)
    // every other column has no overlay, and one (1206, in the middle of the view) has nothing at all
    missing: u => column(u) === 1206 || (u.includes('/over/') && column(u) % 2 === 0)
  });
  await addFeature(page, { type: 'polygon', name: 'Site', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }, { x: 420, y: 350 }, { x: 300, y: 350 }],
    style: { fill: true, fillColor: '#00ff00', fillOpacity: 1, color: '#00ff00', weight: 2 } });
  await still(page);
  // the site as the screen shows it, all through the rounds
  const box = await page.locator('#map').boundingBox();
  const drawn = async () => {
    const png = (await page.screenshot({ clip: { x: box.x + 340, y: box.y + 280, width: 4, height: 4 } })).toString('base64');
    return page.evaluate(async b64 => {
      const img = new Image(), c = document.createElement('canvas');
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      c.width = c.height = 4;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      return x.getImageData(2, 2, 1, 1).data[1] > 200;
    }, png);
  };
  await expect.poll(drawn, 'the site is on the map').toBe(true);
  const seen = [];
  for (const end = Date.now() + 2500; Date.now() < end;) { seen.push(await drawn()); await page.waitForTimeout(60); }
  expect(seen.filter(s => !s).length, 'and never off it').toBe(0);

  expect(await page.evaluate(() => MB.test.baseMapTally().partial), 'part of the view is short of the overlay').toBeGreaterThan(0);
  const times = of => { const n = {}; for (const u of asked) if (u.includes(of) && /\/12\/\d+\/\d+\.png/.test(u)) n[u] = (n[u] || 0) + 1; return n; };
  const over = times('/over/'), under = times('/under/');
  const short = Object.keys(over).filter(u => column(u) % 2 === 0 && column(u) !== 1206);
  expect(short.length).toBeGreaterThan(2);
  expect(Math.max(...short.map(u => over[u])), 'the missing one is asked for once, and twice more').toBe(3);
  expect(Math.max(...Object.keys(over).filter(u => column(u) % 2).map(u => over[u])), 'a tile that is whole, once').toBe(1);
  expect(Math.max(...Object.values(under)), 'and what was there already, once').toBe(1);
});

test('an offline download of a blended base map stores every sublayer, and the map finds them again', async ({ page }) => {
  const { asked } = await blendedMap(page);
  // somewhere the map has not been, so that every tile of it is really asked for and nothing of an earlier view
  // can be counted in
  const at = asked.length;
  await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 12));
  await still(page);
  await expect.poll(() => asked.slice(at).filter(u => u.includes('/under/')).length).toBeGreaterThan(3);
  const wanted = Array.from(new Set(asked.slice(at).filter(u => /\/(under|over)\//.test(u))));

  const stored = await page.evaluate(() => MB.test.offlineUrls(12, 12));
  expect(stored.length, 'the download has tiles to store').toBeGreaterThan(3);
  expect(wanted.filter(u => !stored.includes(u)), 'every address the map asked for would be downloaded').toEqual([]);
  // and each tile of the view is stored once per sublayer
  expect(stored.filter(u => u.includes('/under/')).length, 'the lower sublayer').toBeGreaterThan(3);
  expect(stored.filter(u => u.includes('/over/')).length, 'and the one over it').toBeGreaterThan(3);
});

test('a sublayer that failed once is drawn again without the map being touched', async ({ page }) => {
  // The engine keeps what a tile was composed of, so a sublayer that was down for a moment would be missing from
  // the map until the base map was switched. It is asked for again instead - and only a few times.
  const failed = new Set();
  let overAsked = 0;
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    const u = route.request().url();
    const head = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (!/\.png/.test(u)) return route.abort();
    if (u.includes('/over/')) {
      overAsked++;
      if (!failed.has(u)) { failed.add(u); return route.fulfill({ status: 503, headers: head, body: '' }); }
    }
    return route.fulfill({ status: 200, contentType: 'image/png', headers: head, body: Buffer.from(u.includes('/over/') ? BLUE : RED, 'base64') });
  });
  await page.goto('/');
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.evaluate(() => {
    MB.settings.providers = [{
      id: 'bl', name: 'Blend', type: 'multi', key: '', maxZoom: 18, tileSize: 256, format: 'image/png',
      url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', attribution: 'Blend fixture', alphas: [1, 0.5],
      sublayers: [
        { type: 'xyz', url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, tileSize: 256 },
        { type: 'xyz', url: 'https://tiles.example.com/over/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, tileSize: 256 }
      ]
    }];
    MB.saveSettings();
    MB.setBasemap('custom:bl');
  });
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await still(page);
  const middle = page => page.evaluate(() => { const s = MB.test.size(); return MB.test.mapPixel(s.x / 2, s.y / 2); });
  await expect.poll(async () => (await middle(page))[2], 'the sublayer that failed is not drawn at first').toBeLessThan(60);

  // nothing is touched: no pan, no zoom, no switch of base map
  await expect.poll(async () => (await middle(page))[2], { message: 'and it is there a few seconds later, by itself', timeout: 15000 }).toBeGreaterThan(60);
  const after = overAsked;
  await page.waitForTimeout(6000);
  expect(overAsked, 'and a sublayer that is up again is not asked over and over').toBe(after);
});

test('a blended map is not taken a level deeper for a picture where that would lose a sublayer', async ({ page }) => {
  const asked = [];
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    const u = route.request().url();
    asked.push(u);
    if (!/\.png/.test(u)) return route.abort();
    return route.fulfill({
      status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
      body: Buffer.from(u.includes('/over/') ? BLUE : RED, 'base64')
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.evaluate(() => {
    MB.settings.providers = [{
      id: 'bl', name: 'Blend', type: 'multi', key: '', maxZoom: 18, tileSize: 256, format: 'image/png',
      url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', attribution: 'Blend fixture', alphas: [1, 0.5],
      sublayers: [
        { type: 'xyz', url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, tileSize: 256 },
        // the one over it stops at this very level: a picture a level deeper would simply not have it
        { type: 'xyz', url: 'https://tiles.example.com/over/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 12, tileSize: 256 }
      ]
    }];
    MB.saveSettings();
    MB.setBasemap('custom:bl');
  });
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await still(page);
  expect(await page.evaluate(() => MB.test.sharperBaseMap(2)), 'there is no sharper base map to be had here').toBe(null);

  // and one level up, where both sublayers reach the deeper level, there is
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 11));
  await still(page);
  expect(await page.evaluate(() => MB.test.sharperBaseMap(2)), 'at 11 both of them reach 12').not.toBe(null);
});
