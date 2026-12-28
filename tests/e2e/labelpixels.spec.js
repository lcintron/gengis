// What the map draws a label as, against what the page would have drawn.
//
// The labels and icons under the user's objects are drawn by the map itself, from a picture it makes of the very
// element the page would have shown (js/mapkit/picture.js). The two must look the same: the same ink, as
// see-through as the stylesheet asks for, with the same shadows around it. This spec puts one of each on the map
// at once and compares the pixels, at a pixel ratio of 1 and of 2, for a label of text and for one that is a
// drawing. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start } = require('./support/app');

guard(test);

const PATCH = 44;   // the patch of map around each label that is compared, in CSS pixels

// The two patches, read from one screenshot so that both went through the same encoder.
async function patches(page, where) {
  const box = await page.locator('#map').boundingBox();
  const shot = async at => page.screenshot({ clip: { x: box.x + at.x - PATCH / 2, y: box.y + at.y - PATCH / 2, width: PATCH, height: PATCH } });
  return { drawn: await shot(where.drawn), html: await shot(where.html) };
}

/* How far apart two pictures of the same thing are, measured so that where the ink sits does not count - only how
 * much of it there is. The map's own picture and the page's element are placed a fraction of a pixel apart, which
 * on the edge of a letter is a large difference in that one pixel and no difference at all to the eye; ink laid
 * down twice, on the other hand, changes the whole patch: the lightest pixel, the average, and the dark halo the
 * shadows make. So those three are what is compared. */
async function compare(page, a, b) {
  return page.evaluate(async ([x, y]) => {
    const read = async d => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + d;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height).data;
    };
    const measure = px => {
      const light = [];
      for (let i = 0; i < px.length; i += 4) light.push((px[i] + px[i + 1] + px[i + 2]) / 3);
      light.sort((p, q) => p - q);
      const mean = list => list.reduce((t, v) => t + v, 0) / list.length;
      const tenth = Math.max(1, Math.round(light.length / 10));
      return { lightest: Math.round(light[light.length - 1]), mean: Math.round(mean(light)), halo: Math.round(mean(light.slice(0, tenth))) };
    };
    return { drawn: measure(await read(x)), html: measure(await read(y)) };
  }, [a.toString('base64'), b.toString('base64')]);
}

for (const ratio of [1, 2]) {
  for (const kind of ['icon', 'text']) {
    test(`a ${kind} the map draws itself looks like the element it stands for, at ${ratio}x`, async ({ browser, baseURL }) => {
      const context = await browser.newContext({ baseURL, deviceScaleFactor: ratio });
      try {
        const page = await context.newPage();
        await start(page);
        // the two of them well apart, clear of the toolbar and the panel
        const where = await page.evaluate(k => MB.test.labelTwice(k, { x: 300, y: 250 }, { x: 500, y: 250 }), kind);
        expect(where.by, 'one drawn by the map, one by the page').toEqual(['engine', 'html']);
        await page.waitForTimeout(600); // the picture is made on the next frame, then the pane is drawn again
        const shots = await patches(page, where);
        const how = await compare(page, shots.drawn, shots.html);
        const said = `the map drew ${JSON.stringify(how.drawn)}, the page ${JSON.stringify(how.html)}`;

        // Ink laid down more than once (a pass per shadow that paints the ink along with it) shows up here: a disc
        // of white at 92% over the map comes out solid white, and the shadows come out heavier than the page's.
        expect(Math.abs(how.drawn.lightest - how.html.lightest), 'as see-through as the element: ' + said).toBeLessThanOrEqual(6);
        expect(Math.abs(how.drawn.halo - how.html.halo), 'the same shadow around it: ' + said).toBeLessThanOrEqual(12);
        expect(Math.abs(how.drawn.mean - how.html.mean), 'and as much ink in all: ' + said).toBeLessThanOrEqual(6);
      } finally {
        await context.close();
      }
    });
  }
}

/* ---------------------------------------------------------------- the shop behind the pictures
 * One picture is made per label and kept while a pane is drawing with it. Three things that went wrong once and
 * must not again: a label whose first marker leaves the map before the picture is made, a label that cannot be
 * drawn at all, and a pane that simply rests. */

test('a label whose marker is gone before its picture is made is drawn the next time it is asked for', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.grids.setSystem('mgrs'));
  // The grid builds its labels afresh on every move, so moving several times in a row leaves labels that were
  // asked for and taken off the map again inside one frame.
  for (let i = 0; i < 12; i++) await page.evaluate(n => MB.test.setView(40 + n * 0.02, -100 - n * 0.02, 11), i);
  await page.evaluate(() => MB.test.setView(40, -100, 11));
  await expect.poll(() => page.evaluate(() => MB.test.overlayLabels('grid').length),
    { message: 'the grid has labels up' }).toBeGreaterThan(2);
  await expect.poll(() => page.evaluate(() => MB.test.overlayLabels('grid').filter(l => !l.box).length),
    { message: 'and every one of them is drawn' }).toBe(0);
});

// (one with nothing in it, and one the page can show and a picture cannot)
for (const kind of ['empty', 'undrawable']) {
  test(`a label that cannot be drawn is tried twice and is then the page's (${kind})`, async ({ page }) => {
    await start(page);
    await page.evaluate(k => MB.test.labelTwice(k, { x: 300, y: 250 }, { x: 500, y: 250 }), kind);
    await page.waitForTimeout(1200);
    const first = await page.evaluate(() => MB.test.pictureStats());
    expect(first.tried, 'tried, and not again and again').toBeLessThanOrEqual(2);
    expect(first.failed, 'and remembered as one that cannot be drawn').toBe(1);
    await page.waitForTimeout(1200);
    const later = await page.evaluate(() => MB.test.pictureStats());
    expect(later.tried, 'still not tried again a second later').toBe(first.tried);

    // and it is there: the page shows it, where and as large as the one that was the page's from the start
    const [low, high] = await page.evaluate(() => MB.test.labelTwice());
    expect(low.by, 'the page draws it instead').toBe('html');
    expect(low.shown, 'on the map').toBe(true);
    if (kind === 'undrawable') expect(low.box.width, 'with a size').toBeGreaterThan(10);
    expect({ w: low.box.width, h: low.box.height }, 'the same as its twin').toEqual({ w: high.box.width, h: high.box.height });
    expect(Math.abs(high.box.x - low.box.x - 200), 'in its own place').toBeLessThanOrEqual(0.5);
    expect(Math.abs(high.box.y - low.box.y), 'on its own row').toBeLessThanOrEqual(0.5);
  });
}

test('a picture a resting pane is drawing with is not counted as unused', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 9));
  await expect.poll(() => page.evaluate(() => MB.test.placeNames().filter(n => n.shown).length),
    { message: 'the map has names up' }).toBeGreaterThan(2);
  const names = await page.evaluate(() => MB.test.overlayLabels('places').length);

  // Nothing moves and nothing changes: whatever is on the screen is still in use. One more label is put on the
  // map so that a batch - and the sweep that follows it - really runs while the panes rest.
  await page.evaluate(() => MB.test.labelTwice('icon', { x: 300, y: 450 }, { x: 500, y: 450 }));
  await page.waitForTimeout(900);
  const stats = await page.evaluate(() => MB.test.pictureStats());
  expect(stats.idle, 'every picture on the screen is held by the pane that draws it').toBe(0);
  expect(await page.evaluate(() => MB.test.overlayLabels('places').filter(l => l.box).length),
    'and the names are all still drawn').toBe(names);
});

test('two of the same label at one place are drawn once and both can be clicked', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.twinsAtOnePoint({ x: 400, y: 300 }));
  await page.waitForTimeout(600);
  const both = await page.evaluate(() => MB.test.twinsAtOnePoint());
  expect(both.length).toBe(2);
  expect(both.every(d => d.by === 'engine'), 'the map draws them').toBe(true);
  expect(both.every(d => d.box && d.box.width > 0), 'and each of them has a box to be found by').toBe(true);
  expect(both[0].box, 'the same box: they are at the same place').toEqual(both[1].box);
  expect(await page.evaluate(() => MB.test.symbolsRendered('mb-data-markers')),
    'drawn once, not twice over itself').toBe(1);
});
