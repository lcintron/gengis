// A device that cannot draw the map: the message that takes the map's place, and the way out with your work.
//
// Two ways in, and both are checked here against the real app: the engine cannot start at all (no WebGL), and the
// engine's graphics context is lost and never comes back. The message is the same page in all three shells (the
// desktop app and the Android app run this very page); what differs is the line of advice, so that is checked by
// the shell the page thinks it is in. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, blockOutside, LOCAL } = require('./support/app');

guard(test);

// The file the app hands over to be saved, caught in the page: a save here must never reach the machine's own
// folders.
async function catchSaves(page) {
  await page.addInitScript(() => {
    // No file picker in this page: the app then writes the file the way a browser without one does, which is the
    // path a case can catch. (A picker would open a window of the machine's own and wait there forever.)
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
    window.savedFiles = [];
    const made = URL.createObjectURL.bind(URL);
    let last = null;
    window.URL.createObjectURL = blob => { last = blob; return made(blob); };
    const anchor = HTMLAnchorElement.prototype, clicked = anchor.click;
    anchor.click = function () {
      if (this.hasAttribute('download')) { window.savedFiles.push({ name: this.getAttribute('download'), blob: last }); return undefined; }
      return clicked.apply(this, arguments);
    };
  });
}
const savedText = (page, i) => page.evaluate(n => window.savedFiles[n].blob.text(), i);

// A device with no WebGL: the browser hands out no such context, so whatever draws the map cannot start.
async function noWebGL(page) {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type) {
      if (/webgl/i.test(String(type))) return null;
      return get.apply(this, arguments);
    };
  });
}

test('with no WebGL the map\'s box says so, and the projects on the device can still be saved as files', async ({ page }) => {
  // a project saved on this device first, with a map: that is what has to come back out without one
  await catchSaves(page);
  await start(page);
  await page.evaluate(() => { MB.state.projectName = 'Field survey'; MB.autosave(); });
  await page.waitForFunction(() => MB.projects.savedAt > 0);

  await noWebGL(page);
  await page.reload();
  const box = page.locator('#map .mb-no-map-box');
  await expect(box, 'the map\'s box carries the message').toBeVisible();
  await expect(box).toContainText('This device cannot draw the map');
  await expect(box, 'and what to try in a browser').toContainText('Try another browser');
  await expect(page.locator('#splash'), 'the page is not left behind the splash').toBeHidden();

  // the project this device has saved, offered by name and written out as a file
  const row = page.locator('.mb-no-map-list li', { hasText: 'Field survey' });
  await expect(row).toBeVisible();
  await row.locator('button').click();
  await page.waitForFunction(() => window.savedFiles.length > 0);
  const saved = await page.evaluate(() => window.savedFiles[0].name);
  expect(saved, 'a project file').toMatch(/\.gengis/);
  const data = JSON.parse(await savedText(page, 0));
  expect(data.name, 'the project it offered, whole').toBe('Field survey');
  expect(Array.isArray(data.layers)).toBe(true);
});

test('with no WebGL every project is listed, in its newer copy, and a very old one leaves its keys behind', async ({ page }) => {
  await catchSaves(page);
  await start(page);
  await page.evaluate(() => { MB.state.projectName = 'Field survey'; MB.autosave(); });
  await page.waitForFunction(() => MB.projects.archived && JSON.parse(localStorage.getItem('gengis.project')).name === 'Field survey');
  // a dozen more in the database, and the open one saved once more where the database never heard of it
  const kept = await page.evaluate(async () => {
    const data = JSON.parse(localStorage.getItem('gengis.project'));
    await new Promise((res, rej) => {
      const r = indexedDB.open('gengis-projects');
      r.onsuccess = () => {
        const t = r.result.transaction('projects', 'readwrite');
        for (let i = 1; i <= 12; i++) t.objectStore('projects').put({ id: 'p' + i, name: 'Project ' + i, objects: 0, savedAt: i, data: Object.assign({}, data, { id: 'p' + i, name: 'Project ' + i }) });
        t.oncomplete = res; t.onerror = rej;
      };
    });
    return Object.assign(data, { name: 'Field survey, later', savedAt: new Date(Date.now() + 60000).toISOString() });
  });
  // what localStorage holds when the page next starts, whatever this one writes there as it goes
  const setKept = text => page.addInitScript(t => localStorage.setItem('gengis.project', t), text);
  await setKept(JSON.stringify(kept));
  await noWebGL(page);
  await page.reload();
  const rows = page.locator('.mb-no-map-list li');
  await expect(rows.first()).toBeVisible();
  const names = (await page.locator('.mb-no-map-list li > span').allTextContents()).filter(n => n !== 'Untitled map'); // (the map the app started on)
  expect(names, 'all of them, newest first, the open one once and in the copy that is ahead')
    .toEqual(['Field survey, later'].concat(Array.from({ length: 12 }, (_, i) => 'Project ' + (12 - i))));
  await rows.first().locator('button').click();
  await page.waitForFunction(() => window.savedFiles.length > 0);
  expect(JSON.parse(await savedText(page, 0)).name).toBe('Field survey, later');

  // an autosave of a version before 0.3.0, with the definitions it used in it, keys and all
  await setKept(JSON.stringify({ app: 'map-builder', version: 1, projectName: 'Old survey', basemap: 'custom:o', layers: [], features: [],
    display: { providers: [{ id: 'o', name: 'Old', type: 'xyz', key: 'SECRET', url: 'https://t.example.com/{z}/{x}/{y}.png?key=SECRET' }] } }));
  await page.reload();
  const old = page.locator('.mb-no-map-list li', { hasText: 'Old survey' });
  await expect(old, 'under the name it was given').toHaveCount(1);
  await old.locator('button').click();
  await page.waitForFunction(() => window.savedFiles.length > 0);
  const text = await savedText(page, 0);
  expect(text, 'no key in the file').not.toContain('SECRET');
  expect(JSON.parse(text).name).toBe('Old survey');
});

test('the advice fits the shell the app is running in', async ({ page }) => {
  // the Android app: the same page inside a WebView, which no one can swap for another browser
  await noWebGL(page);
  await page.addInitScript(() => { window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' }; });
  await blockOutside(page);
  await page.goto('/');
  const box = page.locator('#map .mb-no-map-box');
  await expect(box).toContainText('This device cannot draw the map');
  await expect(box, 'what an Android user can do about it').toContainText('Android System WebView');
  await expect(box).not.toContainText('Try another browser');
});

test('a graphics context that never comes back says so, and the open project can still be saved', async ({ page }) => {
  await catchSaves(page);
  await start(page);
  await page.evaluate(() => { MB.state.projectName = 'Lost context'; });

  // the context really taken away, as a driver reset takes it (the map is given its own time to get it back)
  expect(await page.evaluate(() => MB.test.loseEngineContext()), 'the context can be taken away here').toBe(true);
  // what is done meanwhile throws nothing, and is in what is saved
  await page.evaluate(() => { MB.setBasemap('esriSat'); MB.restoreFeature({ type: 'line', name: 'Drawn without a map', style: Object.assign({}, MB.currentStyle), latlngs: [[40, -100], [40.01, -100]] }); });
  const box = page.locator('#map .mb-no-map-box');
  await expect(box, 'after the wait for it to come back').toBeVisible({ timeout: 15000 });
  await expect(box).toContainText('The map stopped being drawn');

  await box.locator('[data-act="save-open"]').click();
  await page.waitForFunction(() => window.savedFiles.length > 0);
  const data = JSON.parse(await savedText(page, 0));
  expect(data.name, 'the project that was open, written from the app and not from storage').toBe('Lost context');
  expect([data.basemap.name, data.features.map(f => f.name)]).toEqual(['Esri World Imagery', ['Drawn without a map']]);
});

// Every tile refused, but only when the map has long drawn its last frame without it. (The coarser ones are then asked
// for a level at a time, down to level 4: this long for each.)
const refuseLate = page => page.route(url => !LOCAL.test(url.href), async route => {
  await new Promise(r => setTimeout(r, 400));
  await route.abort().catch(() => {}); // (the page may be closed by now)
});

test('map tiles that are refused late do not leave the map loading for ever', async ({ page }) => {
  await start(page);
  await page.waitForFunction(() => MB.test.baseMapIn()); // (refused at once, those of the view it opens with)
  await refuseLate(page);
  const pill = page.locator('.mb-busy');
  await expect(pill).toBeHidden();
  await page.evaluate(() => MB.test.setView(41, -101, 14));
  await expect(pill).toContainText('Loading map tiles');
  await expect(pill).toBeVisible();
  await expect(pill, 'once the last of them is refused').toBeHidden({ timeout: 8000 });
});

// When the pill came and went, in ms from now on.
const watchPill = page => page.evaluate(() => {
  const pill = document.querySelector('.mb-busy'), t0 = performance.now();
  let was = null;
  window.pillTimes = [];
  setInterval(() => { const on = !pill.classList.contains('hidden'); if (on !== was) window.pillTimes.push([on, Math.round(performance.now() - t0)]); was = on; }, 20);
});

test('one tile refused at once does not end the loading while the others are still coming', async ({ page }) => {
  await start(page, { tiles: true });
  await page.waitForFunction(() => MB.test.baseMapIn());
  let n = 0;
  await page.route(url => !LOCAL.test(url.href) && /\/14\/\d+\/\d+/.test(url.href), async route => {
    if (n++ === 0) return route.abort();
    await new Promise(r => setTimeout(r, 1500));
    return route.fallback();
  });
  await expect(page.locator('.mb-busy')).toBeHidden();
  await page.evaluate(() => MB.test.setView(41, -101, 14));
  await watchPill(page);
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => MB.test.baseMapIn()), 'they are not here yet').toBe(false);
  await expect(page.locator('.mb-busy')).toBeHidden({ timeout: 10000 });
  const times = await page.evaluate(() => window.pillTimes), off = times.filter(([on, at]) => !on && at > 100);
  expect(off[0][1], 'the pill stays until they are in: ' + JSON.stringify(times)).toBeGreaterThan(1500);
});

// The engine draws no frame after either of these.
test('the loading ends when the last thing to be refused is an elevation tile', async ({ page }) => {
  await start(page, { tiles: true });
  await page.waitForFunction(() => MB.test.baseMapIn());
  // (a device that is slow to say that it has no such tile; the engine then asks for the one a level up, and so on)
  await page.evaluate(() => {
    const get = MB.elevStore.get;
    MB.elevStore.get = async function (src, z, x, y, o) {
      if (o && o.local) await new Promise(r => setTimeout(r, 300));
      return get.apply(this, arguments);
    };
    MB.terrain.setRelief(true);
    MB.test.setView(41, -101, 14);
  });
  await expect(page.locator('.mb-busy')).toBeVisible();
  await page.waitForTimeout(4500);
  await expect(page.locator('.mb-busy')).toBeHidden({ timeout: 6000 });
});

test('the loading ends when the last thing to fail is a picture on the ground', async ({ page }) => {
  await start(page, { tiles: true });
  await page.waitForFunction(() => MB.test.baseMapIn());
  await page.route('**/nowhere.png', async route => { await new Promise(r => setTimeout(r, 1200)); await route.abort().catch(() => {}); });
  await page.evaluate(() => {
    MB.state.svgLibrary['img-x'] = { name: 'Plan.png', kind: 'raster', aspect: 1, dataUrl: 'https://example.com/nowhere.png' };
    MB.test.setView(41, -101, 14);
    MB.restoreFeature({ type: 'svg', name: 'Plan', style: MB.deepClone(MB.currentStyle), latlng: [41, -101], svg: { svgId: 'img-x', mode: 'ground', rotation: 0, opacity: 1, width: 600 } });
  });
  await expect(page.locator('.mb-busy')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.locator('.mb-busy')).toBeHidden({ timeout: 6000 });
});

test('a graphics context that comes back after the map was given up, and is lost again, does the page no harm', async ({ page }) => {
  await start(page);
  const lose = () => page.evaluate(() => MB.test.loseEngineContext());
  const giveBack = () => page.evaluate(() => MB.test.giveEngineContextBack());
  await refuseLate(page); // the tiles asked for again are refused after the map's last frame
  expect(await giveBack(), 'nothing to give back yet').toBe(false);

  expect(await lose()).toBe(true);
  const box = page.locator('#map .mb-no-map-box');
  await expect(box).toBeVisible({ timeout: 15000 });
  expect(await giveBack(), 'back, too late').toBe(true);
  expect(await lose(), 'and lost once more').toBe(true);
  expect(await giveBack()).toBe(true);

  await expect(box, 'the message stays').toBeVisible();
  await expect(box.locator('[data-act="save-open"]'), 'and so does the way out').toBeVisible();
});
