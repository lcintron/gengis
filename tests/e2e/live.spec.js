// Live and imported data in a real browser: aircraft from a receiver (drawn by type, turned by track, colored by
// altitude, labeled from zoom 8, standing where they were last reported, opening their details, and filtered),
// vessels from an AIS receiver, a feature service loaded for the view and listed where it was clicked, an imported
// GeoJSON file, and the credits naming the sources that are on. Every feed here is served from the app's own origin.
// (Run with: npm run e2e)
//
// What a feed draws is found by the app's own classes on the elements the map positions (.mb-ac, .mb-ac-rot,
// .mb-ac-label, .mb-vs, .mb-vs-rot, .mb-vs-label) and by where those elements are on screen. That holds only while
// the engine keeps them as elements of the page; should one of them become part of the engine's own drawing, these
// checks need a hook in js/testhooks.js instead of a selector.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, tool, features, still } = require('./support/app');

guard(test);

/* ---------- the feeds: paths on the app's own origin, whichever port it is served from ---------- */
const RECEIVER = '/__e2e/aircraft.json';
const AIS = '/__e2e/ships.json';
const SERVICE = '/__e2e/arcgis/pads/FeatureServer/0';
const feed = (page, path) => new URL(page.url()).origin + path;

// Four aircraft: an airliner high up reporting 450 kt due east, a helicopter hovering low down (its icon stands
// still, so it can be clicked), one on the ground, and one far off the map.
const AIRCRAFT = [
  { hex: 'a1b2c3', flight: 'TEST123', lat: 40.005, lon: -100.02, alt_baro: 35000, gs: 450, track: 90, category: 'A5', seen: 0, seen_pos: 0 },
  { hex: 'ab1234', flight: 'HELI1', lat: 39.995, lon: -99.98, alt_baro: 1200, gs: 0, track: 180, category: 'A7', seen: 0, seen_pos: 0 },
  { hex: 'c0ffee', flight: 'GRND1', lat: 40.002, lon: -100.0, alt_baro: 'ground', gs: 0, track: 0, category: 'A3', seen: 0, seen_pos: 0 },
  { hex: 'dddddd', flight: 'FARAWAY', lat: 50, lon: -100, alt_baro: 10000, gs: 300, track: 0, category: 'A3', seen: 0, seen_pos: 0 }
];
const SHIPS = [
  { mmsi: 366123456, shipname: 'TEST TUG', lat: 40.004, lon: -100.01, speed: 8.2, cog: 45, heading: 45, shiptype: 52, msg_type: 1, last_signal: 0 }
];

// A feed is answered afresh every time, so its snapshot is always current and the aircraft never go stale. Every
// snapshot reports the same positions, so an icon that moves was moved by the app and not by a report; opts.flying
// reports the airliner where 450 kt due east has taken it since the first snapshot (0.0027 degrees of longitude a
// second at this latitude), as a receiver would, and opts.east that many degrees further east (read at every answer).
const EAST_PER_SECOND = 0.0027;
async function routeFeeds(page, opts) {
  let first = 0;
  await page.route(feed(page, RECEIVER), route => {
    const now = Date.now();
    if (!first) first = now;
    const flown = (opts && opts.flying) ? (now - first) / 1000 * EAST_PER_SECOND : ((opts && opts.east) || 0);
    const list = AIRCRAFT.map(a => (a.hex === 'a1b2c3' ? Object.assign({}, a, { lon: a.lon + flown }) : a));
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ now: now / 1000, aircraft: list })
    });
  });
  await page.route(feed(page, AIS), route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ships: SHIPS })
  }));
}

// The receiver's address typed into the Data panel and connected with Enter, as a user does it. The panel is drawn
// anew a moment after the source connects: its box is ticked once it has, which is what the waiting below is for (a
// test quicker than that would click the box the panel is still showing unticked).
async function connect(page, kind, id, url) {
  await page.locator('.tabs button[data-tab="data"]').click();
  const item = page.locator(`[data-${kind}="${id}"]`);
  await item.locator(`.${kind}-url`).fill(url);
  await item.locator(`.${kind}-url`).press('Enter');
  await expect(item.locator(`input[data-act="${kind}-toggle"]`), 'the source is on').toBeChecked();
}

// A feature service of the user's own, answered from the app's own origin: what it says about itself, and two pads
// over the view for whatever box it is asked for. Returns the addresses it was asked at.
const PADS = [
  { name: 'Pad 39A', status: 'Active', ring: [[-100.02, 39.99], [-99.98, 39.99], [-99.98, 40.01], [-100.02, 40.01], [-100.02, 39.99]] },
  { name: 'Pad 39B', status: 'Closed', ring: [[-100.01, 39.995], [-99.99, 39.995], [-99.99, 40.005], [-100.01, 40.005], [-100.01, 39.995]] }
];
// opts.copyright: the credit the service declares for itself (the layer metadata's own field), left out by default
// as many services leave it empty.
async function routeService(page, opts) {
  const asked = [];
  const service = feed(page, SERVICE);
  const about = { name: 'Launch pads', editingInfo: { dataLastEditDate: 1700000000000 } };
  if (opts && opts.copyright != null) about.copyrightText = opts.copyright;
  await page.route(service + '?f=json', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(about)
  }));
  await page.route(service + '/query?**', route => {
    asked.push(route.request().url());
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        type: 'FeatureCollection',
        features: PADS.map(p => ({ type: 'Feature', properties: { NAME: p.name, STATUS: p.status }, geometry: { type: 'Polygon', coordinates: [p.ring] } }))
      })
    });
  });
  await page.evaluate(url => {
    MB.settings.dataServices = [{ id: 'pads', name: 'Launch pads', url, color: '#ff44aa', minZoom: 8 }];
    MB.saveSettings();
    MB.data.buildSets();
  }, service);
  return asked;
}
// Switched on in the Data panel, and loaded: its status line says what it has in view.
async function switchOnService(page) {
  await page.locator('.tabs button[data-tab="data"]').click();
  await page.locator('.data-item[data-id="custom:pads"] input[data-act="toggle"]').check();
  await expect(page.locator('.data-item[data-id="custom:pads"] .dstatus'), 'both features are in view').toContainText('2 features in view');
}

const aircraft = page => page.locator('#map .mb-ac');
const one = (page, call) => page.locator('#map .mb-ac', { has: page.locator(`.mb-ac-label:text-is("${call}")`) });

test('aircraft from a receiver are drawn by type, turned by track, colored by altitude and labeled', async ({ page }) => {
  await start(page);
  await routeFeeds(page);
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  await expect(aircraft(page), 'the three in view, and not the one far away').toHaveCount(3);

  // each by its kind
  await expect(page.locator('#map .mb-ac.mb-ac-large'), 'the airliner and the one on the ground').toHaveCount(2);
  await expect(page.locator('#map .mb-ac.mb-ac-heli'), 'and the helicopter').toHaveCount(1);

  // turned along its track, from the report
  const rot = sel => page.locator(sel).locator('.mb-ac-rot');
  expect(await rot('#map .mb-ac.mb-ac-heli').evaluate(el => el.style.transform), 'the helicopter reported a track of 180').toBe('rotate(180deg)');
  const plane = one(page, 'TEST123');
  expect(await plane.locator('.mb-ac-rot').evaluate(el => el.style.transform)).toBe('rotate(90deg)');

  // colored by altitude: 35,000 ft and 1,200 ft are not the same color, and neither is one on the ground
  const colors = await page.locator('#map .mb-ac-rot').evaluateAll(els => els.map(e => e.style.color));
  expect(colors.length).toBe(3);
  expect(new Set(colors).size, 'three altitudes, three colors: ' + colors.join(', ')).toBe(3);

  // the callsign, shown from zoom 8 and no closer out (the aircraft themselves are still drawn out there: a label
  // that is hidden and an aircraft that is gone would read the same to the check below)
  await expect(plane.locator('.mb-ac-label')).toBeVisible();
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 7); });
  await page.waitForFunction(() => MB.test.view().zoom === 7);
  await expect(aircraft(page), 'a receiver\'s aircraft are drawn at every zoom').toHaveCount(3);
  await expect(plane, 'this one among them').toHaveCount(1);
  await expect(plane.locator('.mb-ac-label'), 'too far out for callsigns').toBeHidden();
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 14); });
  await page.waitForFunction(() => MB.test.view().zoom === 14);
  await expect(plane.locator('.mb-ac-label')).toBeVisible();
});

// Where the middle of the airliner's icon is on the map, frame by frame for `ms`: each place it was seen at, in order,
// a place once for as long as it stayed there.
const placesOf = (page, ms) => one(page, 'TEST123').evaluate((el, ms) => new Promise(done => {
  const map = document.getElementById('map').getBoundingClientRect(), seen = [], end = performance.now() + ms;
  const look = () => {
    const b = el.getBoundingClientRect(), x = b.x + b.width / 2 - map.x, y = b.y + b.height / 2 - map.y, last = seen[seen.length - 1];
    if (!last || Math.hypot(last.x - x, last.y - y) > 0.01) seen.push({ x, y });
    if (performance.now() < end) requestAnimationFrame(look); else done(seen);
  };
  look();
}), ms);
// (compared to within 1.5 px: the map gives a point in whole pixels)
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('an aircraft icon stands where it was reported for as long as the reports say the same', async ({ page }) => {
  await start(page);
  await routeFeeds(page);
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  await expect(one(page, 'TEST123')).toHaveCount(1);

  // 450 kt due east is about 30 px a second at this zoom, and the receiver is asked every second: two and a half
  // seconds are several reports, and time enough for any movement of the app's own to show
  const seen = await placesOf(page, 2500);
  expect(seen.length, 'the icon never moved: ' + JSON.stringify(seen.slice(0, 5))).toBe(1);
  const reported = await page.evaluate(() => MB.test.toPoint(40.005, -100.02));
  expect(apart(seen[0], reported), 'and it stands at the reported position').toBeLessThan(1.5);
});

test('a new report puts the aircraft icon at the new position in one step', async ({ page }) => {
  await start(page);
  const opts = { east: 0 };
  await routeFeeds(page, opts);
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  const plane = one(page, 'TEST123');
  await expect(plane).toHaveCount(1);
  expect(await plane.evaluate(el => getComputedStyle(el).transitionDuration), 'no transition on the icon').toBe('0s');

  const watching = placesOf(page, 3000);
  opts.east = 0.01; // every report from here on
  const seen = await watching;
  expect(seen.length, 'the old place and the new one, nothing in between: ' + JSON.stringify(seen.slice(0, 5))).toBe(2);
  const [before, after] = await page.evaluate(() => [MB.test.toPoint(40.005, -100.02), MB.test.toPoint(40.005, -100.01)]);
  expect(apart(before, after), 'the two are well apart on the screen').toBeGreaterThan(20);
  expect(apart(seen[0], before), 'first where it was reported').toBeLessThan(1.5);
  expect(apart(seen[1], after), 'then where the new report puts it').toBeLessThan(1.5);
});

test('a click on an aircraft opens details that follow it, and a drawing tool keeps the click', async ({ page }) => {
  await start(page);
  await routeFeeds(page, { flying: true });
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  const heli = page.locator('#map .mb-ac.mb-ac-heli');
  await expect(heli).toHaveCount(1);

  await heli.click();
  const popup = page.locator('.mb-ac-info');
  await expect(popup).toBeVisible();
  await expect(popup.locator('.mb-popup-title'), 'the callsign it reported').toContainText('HELI1');
  await expect(popup, 'with what it is').toContainText('Helicopter');
  await page.keyboard.press('Escape');
  await expect(popup, 'dismissed, and off the page before the next one opens').toHaveCount(0);

  // the airliner is reported further east every second, and its details go with it
  const plane = one(page, 'TEST123');
  await plane.click();
  const shown = page.locator('.mb-data-popup');
  await expect(popup.locator('.mb-popup-title')).toContainText('TEST123');
  // (where it is centered, not its left edge: the box itself grows and shrinks as the details are written again)
  const middle = async () => { const b = await shown.boundingBox(); return b.x + b.width / 2; };
  const opened = await middle();
  await expect.poll(async () => (await middle()) - opened,
    { message: 'the details go with the aircraft', timeout: 8000 }).toBeGreaterThan(8);
  await page.keyboard.press('Escape');

  // with a drawing tool in hand the click goes to the map instead: it adds a point
  await tool(page, 'line');
  const box = await heli.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.dblclick(box.x + 120, box.y + 80);
  // (polled, not waited for: a click the aircraft swallowed leaves nothing to wait for, and the line below is where
  // this has to be answered)
  await expect.poll(async () => (await features(page)).length, { message: 'the click drew on the map' }).toBe(1);
  expect((await features(page))[0].type, 'the click drew instead of opening the aircraft').toBe('line');
  await expect(page.locator('.mb-ac-info')).toHaveCount(0);
});

test('the altitude legend, the type filters and the ground toggle decide what is drawn', async ({ page }) => {
  await start(page);
  const legend = page.locator('#map .mb-alt-legend');
  await expect(legend, 'no legend while nothing is live').toBeHidden();

  await routeFeeds(page);
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  await expect(aircraft(page)).toHaveCount(3);
  await expect(legend, 'the altitude colors are explained on the map').toBeVisible();
  await expect(legend).toContainText('Altitude (ft)');

  // a type switched off takes its aircraft off the map
  await page.locator('input[data-adsb-type="heli"]').uncheck();
  await expect(page.locator('#map .mb-ac.mb-ac-heli')).toHaveCount(0);
  await expect(aircraft(page)).toHaveCount(2);
  await page.locator('input[data-adsb-type="heli"]').check();
  await expect(aircraft(page)).toHaveCount(3);

  // and so does hiding the ones on the ground
  await page.locator('#adsbGround').uncheck();
  await expect(aircraft(page)).toHaveCount(2);
  await expect(one(page, 'GRND1')).toHaveCount(0);

  // the legend goes with the source
  await page.locator('[data-adsb="dump1090"] input[data-act="adsb-toggle"]').uncheck();
  await expect(aircraft(page)).toHaveCount(0);
  await expect(legend).toBeHidden();
});

test('vessels from an AIS receiver are drawn, named and open their details', async ({ page }) => {
  await start(page);
  await routeFeeds(page);
  await connect(page, 'ais', 'aiscatcher', feed(page, AIS));

  const vessel = page.locator('#map .mb-vs');
  await expect(vessel).toHaveCount(1);
  await expect(vessel, 'under way, so drawn as a hull').toHaveClass(/mb-vs-moving/);
  await expect(vessel.locator('.mb-vs-label'), 'named from zoom 10').toHaveText('TEST TUG');
  expect(await vessel.locator('.mb-vs-rot').evaluate(el => el.style.transform), 'pointed along its heading').toBe('rotate(45deg)');

  await vessel.click();
  const popup = page.locator('.mb-vs-info');
  await expect(popup).toBeVisible();
  await expect(popup.locator('.mb-popup-title')).toContainText('TEST TUG');
  await expect(popup, 'with its MMSI').toContainText('366123456');
});

test('a feature service loads the features of the view, and a click lists what is at the point', async ({ page }) => {
  await start(page);
  const asked = await routeService(page);
  await switchOnService(page);

  // what it asked the service for covers everything the map shows (in boxes of its own, however many that takes)
  expect(asked.length, 'the service was asked').toBeGreaterThan(0);
  const boxes = asked.map(u => new URL(u).searchParams.get('geometry').split(',').map(Number));
  const asked4 = { w: Math.min(...boxes.map(b => b[0])), s: Math.min(...boxes.map(b => b[1])), e: Math.max(...boxes.map(b => b[2])), n: Math.max(...boxes.map(b => b[3])) };
  const shown = await page.evaluate(() => { const s = MB.test.size(); return { nw: MB.test.toLatLng(0, 0), se: MB.test.toLatLng(s.x, s.y) }; });
  expect(asked4.w, `west of ${shown.nw.lng}`).toBeLessThanOrEqual(shown.nw.lng);
  expect(asked4.e, `east of ${shown.se.lng}`).toBeGreaterThanOrEqual(shown.se.lng);
  expect(asked4.s, `south of ${shown.se.lat}`).toBeLessThanOrEqual(shown.se.lat);
  expect(asked4.n, `north of ${shown.nw.lat}`).toBeGreaterThanOrEqual(shown.nw.lat);

  // a click inside both of them lists both, by what the service called them
  await tool(page, 'select');
  await click(page, await page.evaluate(() => MB.test.toPoint(40, -100)));
  const popup = page.locator('.mb-identify');
  await expect(popup).toBeVisible();
  await expect(popup.locator('details.mb-ident'), 'one entry per feature at the point').toHaveCount(2);
  await expect(popup).toContainText('Pad 39A');
  await expect(popup).toContainText('Pad 39B');
  await expect(popup).toContainText('Launch pads');
});

test('an imported GeoJSON file is listed where it was clicked', async ({ page }) => {
  await start(page);
  await page.evaluate(async () => {
    const geo = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { name: 'Trail head', surface: 'gravel' }, geometry: { type: 'Point', coordinates: [-100, 40] } }]
    };
    const file = new File([JSON.stringify(geo)], 'trails.geojson', { type: 'application/geo+json' });
    await MB.imports.openFiles([file]);
  });
  await page.waitForFunction(() => MB.imports.sets().length === 1);
  await still(page); // the import moves the map to what it brought in

  await tool(page, 'select');
  const p = await page.evaluate(() => MB.test.toPoint(40, -100));
  await click(page, p);
  const popup = page.locator('.mb-identify');
  await expect(popup).toBeVisible();
  await expect(popup, 'the file it came from').toContainText('trails');
  await expect(popup, 'and what the feature says').toContainText('Trail head');
  await expect(popup).toContainText('gravel');
});

test('the credits name the data sources that are on', async ({ page }) => {
  await start(page);
  const credits = page.locator('[data-mb="credits"]');
  const borders = ['countries', 'admin1'];
  // the border overlays are on to begin with: their source is credited beside the base map's own credit
  await expect(credits).toContainText('Boundaries');

  await page.locator('.tabs button[data-tab="settings"]').click();
  for (const id of borders) {
    await page.locator(`#overlaySection input[data-id="${id}"]`).uncheck();
    await expect(page.locator(`#overlaySection input[data-id="${id}"]`)).not.toBeChecked();
  }
  expect(await page.evaluate(() => MB.data.catalog().filter(d => d.enabled && d.def.group === 'Boundaries').length),
    'neither border overlay is on any more').toBe(0);

  // (read once, not awaited: the credits are what they are going to be by now)
  expect(await credits.textContent(), 'with nothing of theirs on the map, the credit goes').not.toContain('Boundaries');
});

test('a data service of the user\'s own is credited to the service it came from', async ({ page }) => {
  await start(page);
  const credits = page.locator('[data-mb="credits"]');
  expect(await credits.textContent(), 'nothing of the FAA\'s is on the map to begin with').not.toContain('FAA');
  await routeService(page);
  await switchOnService(page);

  // this service declares no credit of its own, so it is credited by the name the user added it under
  // (read once, not awaited: the features are in view, so the credit is what it is going to be)
  expect(await credits.textContent(), 'a service of the user\'s own is not the FAA\'s').not.toContain('FAA');
  await expect(credits, 'the service the features came from is named').toContainText('Launch pads');

  // and the credit belongs to the layer: it goes when the layer does
  await page.locator('.data-item[data-id="custom:pads"] input[data-act="toggle"]').uncheck();
  await expect(credits, 'switched off, it has nothing on the map to be credited for').not.toContainText('Launch pads');
});

test('a data service\'s own copyright text is credited as text, and never as markup', async ({ page }) => {
  await start(page);
  const credits = page.locator('[data-mb="credits"]');
  // What the credits are made of before the layer is on: the base map's own credit and whatever the overlays add.
  // The service's text may hold markup, and the credits are the one place a service's or a project's HTML would
  // reach the page, so what is there is compared element by element and not by what it reads as. All the layer may
  // add is the app's own bare <bdi>, which holds its words and nothing of the service's own.
  const elements = () => credits.evaluate(el => Array.from(el.querySelectorAll('*')).map(e => e.localName + '[' + e.getAttributeNames().sort().join(',') + ']'));
  const before = await elements();

  await routeService(page, { copyright: '  City of <img src=x onerror="window.pwned = 1">Example  \n (2026)  ' });
  await switchOnService(page);

  // waited for by the words every reading of it has in common, so that what the credit is made of is then asked of
  // a credit that is up, however it was put there
  const text = async () => (await credits.textContent()).replace(/\s+/g, ' ');
  await expect.poll(text, { message: 'the credit the service declares for itself' }).toContain('City of');
  expect(await text(), 'what the service declares takes the place of the name, rather than joining it').not.toContain('Launch pads');
  expect(await text(), 'the declared text itself: its markup shown as the text it is, its whitespace collapsed')
    .toContain('City of <img src=x onerror="window.pwned = 1">Example (2026)');
  expect(await elements(), 'the declared text added no element of its own').toEqual(before.concat(['bdi[]']));
  expect(await text(), 'and a service of the user\'s own is not the FAA\'s').not.toContain('FAA');
});

test('a credit that reads like a name every object has is still shown, and still goes', async ({ page }) => {
  // The credits control counts its texts as the keys of a plain object, so a credit that reads "constructor" or
  // "__proto__" would be lost or never shown if the words went in as the key themselves.
  await start(page);
  const credits = page.locator('[data-mb="credits"]');
  const base = new URL(page.url()).origin + '/__e2e/arcgis/';
  const own = [{ id: 'declared', name: 'Odd credit', copyright: 'constructor' }, { id: 'named', name: '__proto__', copyright: '' }];
  for (const s of own) {
    const url = base + s.id + '/FeatureServer/0';
    await page.route(url + '?f=json', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ name: 'Layer', copyrightText: s.copyright, editingInfo: { dataLastEditDate: 1700000000000 } })
    }));
    await page.route(url + '/query?**', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'FeatureCollection', features: [] })
    }));
  }
  await page.evaluate(([b, list]) => {
    MB.settings.dataServices = list.map(s => ({ id: s.id, name: s.name, url: b + s.id + '/FeatureServer/0', color: '#ff44aa', minZoom: 8 }));
    MB.saveSettings();
    MB.data.buildSets();
  }, [base, own]);

  await page.locator('.tabs button[data-tab="data"]').click();
  const box = s => page.locator(`.data-item[data-id="custom:${s.id}"] input[data-act="toggle"]`);
  for (const s of own) await box(s).check();
  await expect(credits, 'the service that declares a text every object already answers to').toContainText('constructor');
  await expect(credits, 'and the one named after the one name an object cannot be given').toContainText('__proto__');

  for (const s of own) await box(s).uncheck();
  await expect(credits, 'switched off, both go').not.toContainText('constructor');
  await expect(credits).not.toContainText('__proto__');
});

// Which data layers are switched on is the user's own doing, not part of the drawing: a step of history must leave
// it alone, on the map and in the list.
test('undo and redo leave a data layer switched on, on the map and in the list', async ({ page }) => {
  await start(page);
  const credits = page.locator('[data-mb="credits"]');
  const row = page.locator('.data-item[data-id="custom:pads"]');
  await routeService(page);

  // an object drawn with the layer off, then the layer switched on, then another object drawn
  await page.evaluate(() => { MB.tools.set('marker'); });
  await page.locator('#map').click({ position: { x: 300, y: 250 } });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  await switchOnService(page);
  await expect(credits, 'the layer is on and credited').toContainText('Launch pads');
  await page.locator('#map').click({ position: { x: 380, y: 300 } });
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);

  // a step back takes the object, never the layer
  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect(await page.evaluate(() => MB.data.catalog().filter(d => d.enabled).map(d => d.def.id)), 'the layer is still on').toContain('custom:pads');
  await expect(row.locator('input[data-act="toggle"]'), 'the list still shows it on').toBeChecked();
  await expect(row.locator('.dstatus'), 'and its features are still on the map').toContainText('2 features in view');
  await expect(credits, 'with its credit').toContainText('Launch pads');

  // and a step forward
  await page.locator('#redoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  await expect(row.locator('input[data-act="toggle"]')).toBeChecked();
  await expect(credits).toContainText('Launch pads');

  // what is saved after an undo says the layer is on, not off as the step had it
  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect(await page.evaluate(() => MB.serializeProject().dataSources.map(d => [d.name, d.enabled])), 'the project saved after an undo')
    .toEqual([['Launch pads', true]]);
});

test('details that follow an aircraft are moved, never written again: the keyboard stays where the reader put it', async ({ page }) => {
  await start(page);
  await routeFeeds(page, { flying: true });
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  const heli = page.locator('#map .mb-ac.mb-ac-heli');
  await expect(heli).toHaveCount(1);
  await heli.click();
  const popup = page.locator('.mb-ac-info');
  await expect(popup).toBeVisible();

  // a reader reaches a button in the details and selects some of the words in them
  const before = await page.evaluate(() => {
    const info = document.querySelector('.mb-ac-info'), host = info.parentNode;
    window.popupTaken = 0;
    window.popupWatch = new MutationObserver(ms => ms.forEach(m => m.removedNodes.forEach(n => { if (n === info) window.popupTaken++; })));
    window.popupWatch.observe(host, { childList: true });
    const btn = info.querySelector('a, button');
    if (btn) btn.focus();
    const words = info.querySelector('.mb-popup-title');
    const range = document.createRange();
    range.selectNodeContents(words);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return { hasButton: !!btn, focused: !!btn && document.activeElement === btn, selection: String(sel) };
  });
  expect(before.hasButton, 'the details hold a link to reach').toBe(true);
  expect(before.focused).toBe(true);
  expect(before.selection.length, 'and words a reader can select').toBeGreaterThan(0);

  // the aircraft reports its new position again and again while that is so
  await page.waitForTimeout(2500);
  const after = await page.evaluate(() => {
    const info = document.querySelector('.mb-ac-info');
    return { taken: window.popupTaken, focused: document.activeElement === info.querySelector('a, button') };
  });
  expect(after.taken, 'what the details say was never taken out and put back').toBe(0);
  expect(after.focused, 'so the link the reader reached still has the keyboard').toBe(true);
  // (the lines that really change - where it is, how long ago it was heard - are written again, as they always
  //  were, so a selection inside those is lost here exactly as it is in the build before this one)
});

test('what a bubble says can be selected, and selecting it never pans the map', async ({ page }) => {
  await start(page);
  await routeFeeds(page);
  await connect(page, 'adsb', 'dump1090', feed(page, RECEIVER));
  const ground = one(page, 'GRND1');
  await expect(ground).toHaveCount(1);
  await ground.click();
  const title = page.locator('.mb-ac-info .mb-popup-title');
  await expect(title).toBeVisible();
  expect(await title.evaluate(el => getComputedStyle(el).userSelect), 'the words are selectable').toBe('text');

  const view = await page.evaluate(() => MB.test.view());
  const box = await title.boundingBox();
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await still(page);
  expect((await page.evaluate(() => String(getSelection()))).length, 'the drag selected the words').toBeGreaterThan(0);
  expect(await page.evaluate(() => MB.test.view()), 'and the map stayed where it was').toEqual(view);
});

/* ---------- what a community network is asked for ---------- */

const NM = 1852;
const metersApart = (a, b) => { // meters over the ground
  const r = Math.PI / 180, h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
};
// A sky with an aircraft every half degree, answered as adsb.fi would: those inside the circle it is asked for. The
// network itself is never reached. (The networks are offered in the native app only, which is what the page is told
// it is.) Returns what was asked, newest last.
const SKY = [];
for (let lat = 34; lat <= 46; lat += 0.5) for (let lng = -108; lng <= -92; lng += 0.5) SKY.push({ hex: (0xa00000 + SKY.length).toString(16), lat, lng });
async function routeNetwork(page) {
  const asked = [];
  await page.route('https://opendata.adsb.fi/**', route => {
    const [, lat, lng, nm] = /\/lat\/([-\d.]+)\/lon\/([-\d.]+)\/dist\/(\d+)$/.exec(route.request().url()).map(Number);
    asked.push({ url: route.request().url(), at: { lat, lng }, nm });
    const list = SKY.filter(a => metersApart(a, { lat, lng }) <= nm * NM);
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ now: Date.now() / 1000, aircraft: list.map(a => ({ hex: a.hex, flight: a.hex.toUpperCase(), lat: a.lat, lon: a.lng, alt_baro: 10000, gs: 300, track: 90, category: 'A3', seen: 0, seen_pos: 0 })) }) });
  });
  await page.evaluate(() => { window.gengisDesktop = window.gengisDesktop || {}; MB.adsb.enable('adsbfi'); });
  return asked;
}
// The next request made after the map came to rest where the test put it.
async function askedAt(page, asked, zoom, bearing, pitch) {
  await page.evaluate(([z, b, p]) => { MB.test.setView(40, -100, z); MB.test.setCamera(b, p); }, [zoom, bearing, pitch]);
  await still(page);
  const n = asked.length;
  await expect.poll(() => asked.length, { message: 'the network is asked again' }).toBeGreaterThan(n);
  return asked[asked.length - 1];
}
const screenPoints = page => page.evaluate(() => {
  const s = MB.test.size(), out = [];
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) out.push(Object.assign({ row: j / 10 }, MB.test.toLatLng(s.x * i / 10, s.y * j / 10)));
  return out;
});

test('a community network is asked for all the ground on the screen, whichever way the map is turned and tilted', async ({ page }) => {
  test.setTimeout(120000);
  await start(page);
  await page.evaluate(() => MB.test.setView(40, -100, 9));
  const asked = await routeNetwork(page);
  for (const pitch of [0, 45, 60]) {
    for (const bearing of [0, 90, 180, -90]) {
      const what = `bearing ${bearing} pitch ${pitch}`;
      const q = await askedAt(page, asked, 9, bearing, pitch);
      if (!bearing && !pitch) expect(q.url, 'flat and north-up, the request it always was').toBe('https://opendata.adsb.fi/api/v2/lat/40.0000/lon/-100.0000/dist/76');
      const points = await screenPoints(page);
      // (flat and north-up the distance is to the northern corners, a mile less here than to the southern ones)
      const slack = !bearing && !pitch ? 1 : 0.1;
      const out = points.filter(p => metersApart(p, q.at) > (q.nm + slack) * NM);
      expect(out, `${what}: ${q.nm} NM around ${q.at.lat}, ${q.at.lng} holds the whole screen`).toEqual([]);
      // and hardly more than it needs: a circle cannot hold two places further metersApart than it is wide
      const widest = Math.max(...points.map(a => Math.max(...points.map(b => metersApart(a, b)))));
      expect(q.nm * NM, `${what}: and is not much larger than the view`).toBeLessThan(widest / 2 * 1.2 + NM);

      // the aircraft on the screen are drawn, each where it was reported
      const calls = await page.evaluate(sky => {
        const s = MB.test.size(), m = 20;
        return sky.map(a => Object.assign({ call: a.hex.toUpperCase() }, MB.test.toPoint(a.lat, a.lng))).filter(p => p.x > m && p.y > m && p.x < s.x - m && p.y < s.y - m);
      }, SKY);
      expect(calls.length, what + ': there are aircraft on the screen').toBeGreaterThan(2);
      const places = () => page.locator('#map .mb-ac').evaluateAll(els => {
        const m = document.getElementById('map').getBoundingClientRect();
        return Object.fromEntries(els.map(e => { const r = e.querySelector('.mb-ac-rot').getBoundingClientRect(); return [e.querySelector('.mb-ac-label').textContent.trim(), { x: r.left - m.left + r.width / 2, y: r.top - m.top + r.height / 2 }]; }));
      });
      await expect.poll(async () => { const at = await places(); return calls.filter(c => !at[c.call]).map(c => c.call); }, { message: what + ': every one of them is drawn' }).toEqual([]);
      const at = await places();
      for (const c of calls) expect(Math.hypot(at[c.call].x - c.x, at[c.call].y - c.y), `${what}: ${c.call} stands where it was reported`).toBeLessThan(2);
    }
  }
});

test('a view larger than a community network answers for leaves out the far edge, never the near one', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(40, -100, 8));
  const asked = await routeNetwork(page);
  for (const bearing of [0, 180]) {
    const q = await askedAt(page, asked, 8, bearing, 60);
    expect(q.nm, 'as much as one request may ask for').toBe(250);
    const out = (await screenPoints(page)).filter(p => metersApart(p, q.at) > (q.nm + 0.1) * NM);
    expect(out.length, 'the view is larger than that').toBeGreaterThan(0);
    out.forEach(p => expect(p.row, `bearing ${bearing}: only the top of the screen is left out`).toBeLessThan(0.25));
    await expect.poll(() => page.evaluate(() => MB.adsb.statusText('adsbfi')), { message: 'and the panel says so' }).toContain('250 NM around the near part of the view');
  }
});
