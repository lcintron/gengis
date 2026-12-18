// Text objects in a real browser: a text on a hidden layer keeps its words across a reload, and placing a text and
// writing in it is one undo step (an empty box left behind leaves no trace). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');

// The app on an empty project, with nothing outside it needed (map tiles, live data).
async function start(page) {
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => route.abort());
  await page.goto('/');
  await page.waitForFunction(() => window.MB && MB.projects && MB.projects.ready && MB.projects.owns());
  await page.evaluate(() => { MB.newProject(); MB.state.projectName = 'E2E Text'; });
  await page.waitForFunction(() => Object.keys(MB.featureLayers).length === 0);
}

const box = page => page.locator('#map textarea.pm-textarea');
const texts = page => page.evaluate(() => MB.serializeProject().features.filter(f => f.type === 'text').map(f => f.text));
const objects = page => page.evaluate(() => Object.keys(MB.featureLayers).length);
const steps = page => page.evaluate(() => MB.history.undo.length);

// The Text tool, a click on the map, the words typed into the box Geoman focuses, then the Select tool (the click
// that ends the typing).
async function placeText(page, words) {
  await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page)).toBeFocused();
  if (words) await page.keyboard.type(words);
  await page.locator('[data-tool="select"]').click();
}

// The eye on the project's only layer row.
const eye = page => page.locator('#layerScroll .layer-node .layer-item [data-act="vis"]');

test('a text on a hidden layer still says what was typed after a reload', async ({ page }) => {
  await start(page);
  await placeText(page, 'Hello world');
  expect(await texts(page)).toEqual(['Hello world']);

  await eye(page).click(); // the layer hidden: its text is off the map, so only the project holds the words
  await expect(box(page)).toHaveCount(0);
  expect(await texts(page)).toEqual(['Hello world']);
  await page.evaluate(() => MB.projects.flush());

  await page.reload();
  await page.waitForFunction(() => window.MB && MB.projects && MB.projects.ready && MB.projects.owns());
  await page.waitForFunction(() => Object.keys(MB.featureLayers).length === 1);
  expect(await texts(page)).toEqual(['Hello world'], 'rebuilt with the layer hidden: the words are kept');

  await eye(page).click(); // shown again: the box on the map says them too
  await expect(box(page)).toHaveValue('Hello world');
  expect(await texts(page)).toEqual(['Hello world']);
});

test('a text that is already empty is left alone when the user clicks away from it', async ({ page }) => {
  await start(page);
  // an empty text as older projects hold them: selected, written in, and left as it was
  await page.evaluate(() => {
    const c = MB.map.getCenter();
    const f = MB.restoreFeature({ type: 'text', latlng: [c.lat, c.lng], text: '', style: MB.deepClone(MB.currentStyle) });
    MB.commit('add text');
    MB.selectFeature(f);
    f.pm.focus();
  });
  await expect(box(page)).toBeFocused();
  const before = await steps(page);
  await page.locator('#map').click({ position: { x: 520, y: 400 } }); // clicked away from it
  expect(await objects(page)).toBe(1, 'an empty text that was already empty is not deleted');
  expect(await texts(page)).toEqual(['']);
  await expect(box(page)).not.toBeFocused();
  expect(await steps(page)).toBe(before, 'and nothing is saved for it');
});

test('placing a text and writing in it is one undo step; a box left empty leaves no trace', async ({ page }) => {
  await start(page);
  const before = await steps(page);
  await placeText(page, 'One step');
  expect(await texts(page)).toEqual(['One step']);
  expect(await steps(page)).toBe(before + 1, 'placing it and writing in it is one step');

  await page.evaluate(() => MB.undo());
  expect(await objects(page)).toBe(0, 'one undo took the whole text away, with no empty box left');
  expect(await texts(page)).toEqual([]);
  await page.evaluate(() => MB.redo());
  expect(await texts(page)).toEqual(['One step'], 'redo brings it back with its words');

  // a box placed and given up on: gone, with nothing added to the project or to history
  const now = await steps(page);
  await placeText(page, '');
  expect(await objects(page)).toBe(1);
  expect(await texts(page)).toEqual(['One step']);
  expect(await steps(page)).toBe(now);
  await expect(box(page)).toHaveCount(1); // (the one that holds "One step")
});
