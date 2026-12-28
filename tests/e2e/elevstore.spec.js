// The elevation tiles this device keeps, in a real browser with its real database: a second visit shows the height of
// the ground without asking the network for anything, a place the service has nothing for is remembered as well, the
// Clear button in Settings deletes what is stored, and a browser that keeps no database still shows heights. While
// elevation is off there is no database at all. (Run with: npm run e2e)
//
// The service is answered from this file with a tile built here (support/ramp.js); on the second visit it is counted
// and refused, so a height shown then can only have come from this device. The browser's own cache is not what answers:
// the tiles are sent "no-store".
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, still } = require('./support/app');
const { rampPng } = require('./support/ramp');

guard(test);

const DB = 'gengis-elevation';
const HOST = 'https://tiles.mapterhorn.com/**';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
const elevText = page => page.locator('#map .mb-status .elev span:last-child');
const toast = page => page.locator('#mb-toast.show');
const settings = page => page.locator('.tabs button[data-tab="settings"]').click();
const idle = page => page.evaluate(() => MB.test.elevationIdle());
const stored = page => page.evaluate(() => MB.test.elevationStored());
const databases = page => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name));

// how: 'tile', 'missing' (404) or 'refused' (no connection). Answers with the list of what was asked for.
async function service(page, how) {
  const asked = [];
  await page.route(HOST, route => {
    asked.push(route.request().url());
    if (how === 'refused') return route.abort('failed');
    if (how === 'missing') return route.fulfill({ status: 404, contentType: 'text/plain', headers: CORS, body: 'no tile' });
    return route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: rampPng(512) });
  });
  return asked;
}
async function switchOn(page) {
  await settings(page);
  await page.locator('#setElevation').check();
}
async function hover(page, p) {
  const q = await at(page, p);
  await page.mouse.move(q.x, q.y);
  await idle(page);
}
const SPOTS = [{ x: 300, y: 220 }, { x: 520, y: 360 }, { x: 700, y: 480 }];
async function heights(page) {
  const out = [];
  for (const p of SPOTS) { await hover(page, p); out.push(await elevText(page).textContent()); }
  return out;
}
// The same device, visited again: the app is opened anew, and the view is the one it was left at.
async function again(page) {
  await page.unroute(HOST);
  const asked = await service(page, 'refused');
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await still(page);
  return asked;
}

test('while elevation is off there is no database and no request', async ({ page }) => {
  await start(page);
  const asked = await service(page, 'tile');
  await settings(page);
  await expect(page.locator('#elevStored')).toHaveText('Stored elevation: 0.0 MB');
  for (const p of SPOTS) await hover(page, p);
  await page.evaluate(() => new Promise(r => setTimeout(r, 500))); // past the dwell and the pause before a write
  expect(await databases(page)).not.toContain(DB);
  expect(asked).toEqual([]);
});

test('a second visit shows the same heights and asks the network for nothing', async ({ page }) => {
  await start(page);
  const first = await service(page, 'tile');
  await switchOn(page);
  await still(page);
  const was = await heights(page);
  was.forEach(t => expect(t).toMatch(/^[\d,]+ m$/));
  expect(first.length).toBeGreaterThan(0);
  expect(await stored(page), 'they are on the device').toBeGreaterThan(rampPng(512).length);
  expect(await databases(page)).toContain(DB);

  const asked = await again(page);
  expect(await heights(page)).toEqual(was);
  expect(asked, 'not one request').toEqual([]);

  // and a point whose tile is not stored does ask: the silence above is the store's doing
  await page.evaluate(() => MB.test.setView(44, -104, 14));
  await still(page);
  await hover(page, SPOTS[0]);
  await expect(elevText(page)).toHaveText('—');
  expect(asked.length).toBeGreaterThan(0);
});

test('a page left at once has still stored what it was showing', async ({ page }) => {
  await start(page);
  await service(page, 'tile');
  await switchOn(page);
  await still(page);
  const was = await heights(page);
  const asked = await again(page); // no waiting for the write: leaving the page is what writes it
  expect(await heights(page)).toEqual(was);
  expect(asked).toEqual([]);
});

test('a place with no elevation is remembered; a failure is not', async ({ page }) => {
  await start(page);
  const first = await service(page, 'missing');
  await switchOn(page);
  await still(page);
  expect(await heights(page)).toEqual(['—', '—', '—']);
  expect(first.length).toBeGreaterThan(0);
  await stored(page);
  const asked = await again(page);
  expect(await heights(page)).toEqual(['—', '—', '—']);
  await expect(page.locator('#map .mb-status .elev')).toHaveAttribute('title', 'No elevation data here');
  expect(asked, 'the 404s are not asked for again').toEqual([]);

  // somewhere new with no connection, and then with one
  await page.evaluate(() => MB.test.setView(44, -104, 14));
  await still(page);
  await hover(page, SPOTS[0]);
  await expect(page.locator('#map .mb-status .elev')).toHaveAttribute('title', 'Elevation is not available right now');
  await stored(page);
  await page.unroute(HOST);
  const back = await service(page, 'tile');
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.evaluate(() => MB.test.setView(44, -104, 14));
  await still(page);
  await hover(page, SPOTS[0]);
  await expect(elevText(page)).toHaveText(/^[\d,]+ m$/);
  expect(back.length).toBeGreaterThan(0);
});

test('Settings says how much is stored, and Clear deletes it', async ({ page }) => {
  await start(page);
  await page.route(HOST, route => route.fulfill({ // a tile with half a megabyte behind it, so the line has a figure to show
    status: 200, contentType: 'image/png', headers: CORS, body: Buffer.concat([rampPng(512), Buffer.alloc(512 * 1024)])
  }));
  await switchOn(page);
  await still(page);
  await hover(page, SPOTS[1]);
  const bytes = await stored(page);
  const line = page.locator('#elevStored');
  await expect(line, 'written while Settings is open').toHaveText('Stored elevation: ' + (bytes / 1048576).toFixed(1) + ' MB');
  expect(bytes).toBeGreaterThan(512 * 1024);

  // the figure is there on the next visit too, with elevation off and the database left alone
  await page.locator('#setElevation').uncheck();
  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await settings(page);
  await expect(line).toHaveText('Stored elevation: ' + (bytes / 1048576).toFixed(1) + ' MB');

  const clear = page.locator('#elevClear');
  await expect(clear.locator('svg'), 'the button has its icon').toHaveCount(1);
  await clear.click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Delete the elevation tiles stored on this device?');
  await ask.locator('[data-no]').click();
  await expect(line).not.toHaveText('Stored elevation: 0.0 MB');
  await clear.click();
  await ask.locator('[data-yes]').click();
  await expect(toast(page)).toHaveText('Stored elevation cleared');
  await expect(line).toHaveText('Stored elevation: 0.0 MB');
  expect(await page.evaluate(name => new Promise((res, rej) => {
    const r = indexedDB.open(name);
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const q = r.result.transaction('tiles').objectStore('tiles').count(); q.onsuccess = () => { r.result.close(); res(q.result); }; };
  }), DB), 'nothing is left in the database').toBe(0);
});

test('a browser that will not keep a database still shows heights', async ({ page }) => {
  await page.addInitScript(name => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (n, v) {
      if (n === name) throw new DOMException('not here', 'SecurityError');
      return open.call(this, n, v);
    };
  }, DB);
  await start(page);
  const asked = await service(page, 'tile');
  await switchOn(page);
  await still(page);
  const was = await heights(page);
  was.forEach(t => expect(t).toMatch(/^[\d,]+ m$/));
  const n = asked.length;
  expect(await heights(page), 'from memory the second time').toEqual(was);
  expect(asked.length).toBe(n);
});

test('the database taken away by another window while it is in use: the heights go on', async ({ page, context }) => {
  await start(page);
  const asked = await service(page, 'tile');
  await switchOn(page);
  await still(page);
  await heights(page);
  await stored(page);

  const other = await context.newPage();
  await other.route('**/*', route => (/^http:\/\/localhost/.test(route.request().url()) ? route.continue() : route.abort()));
  await other.goto('/privacy.html');
  const how = await other.evaluate(name => new Promise(res => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => res('deleted'); r.onerror = () => res('failed');
    setTimeout(() => res('blocked'), 5000);
  }), DB);
  expect(how, 'this window lets go of it').toBe('deleted');
  await other.close();

  await page.bringToFront();
  const n = asked.length;
  await page.evaluate(() => MB.test.setView(44, -104, 14));
  await still(page);
  (await heights(page)).forEach(t => expect(t).toMatch(/^[\d,]+ m$/));
  expect(asked.length).toBeGreaterThan(n);
});
