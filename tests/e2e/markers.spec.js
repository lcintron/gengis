// What the map shows as HTML, in a real browser: a pin drawn exactly where the engine draws the ground under it and
// still there after a pan and a zoom, a click that picks it without also being a click on the map, its right-click
// menu, a bubble that opens at it and closes on a click on the map, on Escape and on its close button, and the
// place names. (Run with: npm run e2e)
//
// These are the parts only a real engine can answer for - above all that nothing drifts against the base map, which
// is the first thing an eye notices. Everything that is arithmetic alone (an icon's box and anchor, which side a tip
// goes on, how far a bubble moves the map, the wait before a hover tip) is in
// tests/mapkithtml.test.js, with no browser.
//
// What is drawn is found by the app's own classes (.mb-pin, .mb-popup-box) and by MB.test; no spec names the map
// library (tests/parity.test.js).
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, rightClick, drag, tool, selected, features, addFeature, still } = require('./support/app');

guard(test);

const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
// Where the drawing is, against where the engine puts the ground beneath it.
async function agrees(page, id, what) {
  const both = await page.evaluate(i => {
    const p = MB.test.ring(i)[0];
    return { drawn: MB.test.drawnAt(i), ground: MB.test.enginePoint(p.lat, p.lng) };
  }, id);
  expect(both.drawn, what + ': it is drawn').not.toBe(null);
  expect(Math.abs(both.drawn.x - both.ground.x), what + ': across').toBeLessThanOrEqual(0.5);
  expect(Math.abs(both.drawn.y - both.ground.y), what + ': down').toBeLessThanOrEqual(0.5);
}

test('a pin is drawn where the engine draws the ground under it, through a pan and a zoom', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await expect(page.locator('#map .mb-pin')).toHaveCount(1);
  await agrees(page, id, 'where it was placed');

  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat + 0.004, v.lng - 0.006, v.zoom); });
  await still(page);
  await agrees(page, id, 'after a pan');

  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, v.zoom - 2.25); });
  await still(page);
  await agrees(page, id, 'after a zoom to a quarter level');

  // and it is back in place within the frame the map draws itself in, not a frame later: a frame late is the drift
  // the eye sees as the pin swimming over the ground
  await page.evaluate(async () => {
    const v = MB.test.view();
    MB.test.setView(v.lat + 0.02, v.lng + 0.03, v.zoom + 1);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await agrees(page, id, 'in the frame the move is drawn in');
});

// A pan is taken by the boxes things are in and not by the things (js/mapkit/html.js), so where each really is has to
// be read while the map is moving: in every frame of a flick and of the glide after it, off the page as it is drawn.
for (const bearing of [0, 35]) {
  test(`a pin, a text and the handles of a line stay on the ground in every frame of a flick (bearing ${bearing})`, async ({ page }) => {
    await start(page);
    const pin = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
    const text = await addFeature(page, { type: 'text', name: 'Words', at: { x: 520, y: 260 } });
    const line = await addFeature(page, { type: 'line', points: [{ x: 300, y: 420 }, { x: 420, y: 470 }, { x: 560, y: 410 }] });
    await tool(page, 'select');
    await page.evaluate(b => MB.test.setCamera(b, 0), bearing);
    await still(page);
    await click(page, await page.evaluate(id => MB.test.hitPoint(id), line));
    await expect(page.locator('#map .mb-edit-h.mb-vertex')).toHaveCount(3);
    await still(page);

    await page.evaluate(([ids, lineId]) => {
      const watch = window.panWatch = { moved: 0, worst: 0, what: '', missed: 0, stop: false };
      const map = document.getElementById('map').getBoundingClientRect();
      const off = (what, p, q) => { const d = Math.hypot(p.x - q.x, p.y - q.y); if (!(d <= watch.worst)) { watch.worst = d; watch.what = what; } };
      const places = ids.map(id => MB.test.ring(id)[0]), points = MB.test.ring(lineId);
      let last = '';
      const look = () => {
        if (watch.stop) return;
        const v = JSON.stringify(MB.test.view());
        if (v !== last) { watch.moved++; last = v; }
        ids.forEach((id, i) => {
          const drawn = MB.test.drawnAt(id), ground = MB.test.enginePoint(places[i].lat, places[i].lng);
          if (drawn) off(id, drawn, ground); else watch.missed++;
          // and it can be pressed there, just above its foot (a glide may take it under the app's own panels)
          const under = drawn ? document.elementsFromPoint(map.left + drawn.x, map.top + drawn.y - 12) : [];
          if (i === 0 && !under.some(el => el.closest('.mb-marker-pane'))) watch.missed++;
        });
        document.querySelectorAll('#map .mb-edit-h.mb-vertex').forEach((el, i) => {
          const r = el.getBoundingClientRect(), g = MB.test.enginePoint(points[i].lat, points[i].lng);
          off('handle ' + i, { x: r.left + r.width / 2 - map.left, y: r.top + r.height / 2 - map.top }, g);
        });
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, [[pin, text], line]);
    await drag(page, { x: 640, y: 200 }, { x: 480, y: 330 }, { steps: 6 }); // let go while it is moving: it glides on
    await page.waitForTimeout(300);
    await drag(page, { x: 300, y: 200 }, { x: 460, y: 180 }, { steps: 25 });
    await still(page);
    const seen = await page.evaluate(() => { window.panWatch.stop = true; return window.panWatch; });
    expect(seen.moved, 'the map was read while it moved').toBeGreaterThan(8);
    expect(seen.missed, 'the pin could be pressed where it stood, in every frame').toBe(0);
    expect(seen.worst, 'the furthest anything was from its place: ' + seen.what).toBeLessThanOrEqual(0.1);
  });
}

// A pane whose style is written to on every frame has the browser build its list of the page's layers anew on every
// frame, which with a few pins is as much of a phone's frame as the map itself (js/mapkit/html.js, slidePane).
test('a pan writes to the style of no pane until the map has arrived, and leaves nothing holding one', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await tool(page, 'select');
  await still(page);
  await page.evaluate(() => {
    const pane = document.querySelector('#map .mb-marker-pane'), seen = window.paneWatch = { places: 0, written: 0, stop: false };
    new MutationObserver(list => { seen.written += list.length; }).observe(pane, { attributes: true, attributeFilter: ['style'] });
    let last = '';
    (function look() {
      if (seen.stop) return;
      const r = pane.getBoundingClientRect(), now = r.left + ' ' + r.top;
      if (now !== last) { seen.places++; last = now; }
      requestAnimationFrame(look);
    })();
  });
  await drag(page, { x: 640, y: 200 }, { x: 480, y: 330 }, { steps: 25 });
  await still(page);
  const seen = await page.evaluate(() => {
    window.paneWatch.stop = true;
    return Object.assign({ held: document.querySelector('#map .mb-marker-pane').getAnimations().length }, window.paneWatch);
  });
  expect(seen.places, 'the pane was seen in one place after another').toBeGreaterThan(8);
  expect(seen.written, 'its style is written once it is over').toBeLessThanOrEqual(3);
  expect(seen.held, 'nothing holds it at rest').toBe(0);
  await agrees(page, id, 'after the pan');

  // Held still before it is let go, so that no glide and no last step comes after: it rests all the same.
  const held = () => page.evaluate(() => document.querySelector('#map .mb-marker-pane').getAnimations().length);
  const box = await page.locator('#map').boundingBox();
  await page.mouse.move(box.x + 480, box.y + 330);
  await page.mouse.down();
  await page.mouse.move(box.x + 560, box.y + 270, { steps: 10 });
  await page.waitForTimeout(500);
  expect(await held(), 'held while the button is down').toBeGreaterThan(0);
  await page.mouse.up();
  await expect.poll(held, 'and let go with it').toBe(0);
  await agrees(page, id, 'after a drag that ended standing still');
});

test('a click picks a marker and is not also a click on the map', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await tool(page, 'select');

  await click(page, await hit(page, id));
  await expect.poll(() => selected(page)).toMatchObject({ id });
  // a click on the map itself does let it go, which is how we know the first click never reached the map
  await click(page, { x: 200, y: 460 });
  await expect.poll(() => selected(page)).toBe(null);
});

test('after a pan, the first click on the marker that is picked counts, with Shift and without', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 }, attrs: { Pad: '39A' } });
  await tool(page, 'select');
  const bubble = page.locator('.mb-data-popup');
  await click(page, await hit(page, id));
  await expect(bubble).toBeVisible();
  await bubble.locator('.mb-popup-close-button').click(); // (Escape would let the marker go as well)
  await expect(bubble).toHaveCount(0);
  expect(await selected(page), 'the marker is still picked').toMatchObject({ id });

  await drag(page, { x: 600, y: 420 }, { x: 640, y: 440 });
  await still(page);
  await click(page, await hit(page, id));
  await expect(bubble, 'its bubble opens again').toBeVisible();
  await page.waitForTimeout(500);

  await drag(page, { x: 600, y: 420 }, { x: 640, y: 440 });
  await still(page);
  expect(await selected(page)).toMatchObject({ id });
  await page.keyboard.down('Shift');
  await click(page, await hit(page, id));
  await page.keyboard.up('Shift');
  expect(await selected(page), 'and Shift and a click lets it go').toBe(null);
});

test('a right-click on a marker opens the object\'s own menu, not the map\'s', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await tool(page, 'select');
  await rightClick(page, await hit(page, id));
  await expect(page.locator('.mb-ctx:not(.sub)').first()).toBeVisible();
  await expect(page.locator('.mb-ctx:not(.sub) li', { hasText: 'Duplicate' })).toHaveCount(1);
  await expect(page.locator('.mb-ctx:not(.sub) li', { hasText: 'Add marker here' }), 'nothing of the map menu').toHaveCount(0);
});

test('a bubble opens over the pin a search drops, and closes on a click on the map, on Escape and on its button', async ({ page }) => {
  await start(page);
  const bubble = page.locator('#map .mb-popup-box');
  const pin = page.locator('#map .mb-pin');
  const search = async where => {
    await page.locator('#searchInput').fill(where);
    await page.locator('#searchInput').press('Enter');
    await expect(pin).toHaveCount(1);
    await expect(bubble).toHaveCount(1);
    await still(page);
  };

  await search('41.5062, -72.5321');
  await expect(bubble.locator('.mb-popup-title')).toContainText('Coordinates');
  // it stands over the pin, inside the map
  const map = await page.locator('#map').boundingBox(), box = await bubble.boundingBox(), p = await pin.boundingBox();
  expect(Math.abs((box.x + box.width / 2) - (p.x + p.width / 2)), 'centred over its pin').toBeLessThanOrEqual(8);
  expect(box.y + box.height, 'and above it').toBeLessThanOrEqual(p.y + p.height);
  expect(box.y, 'brought inside the map, not cut off above it').toBeGreaterThanOrEqual(map.y);

  // a click inside the bubble is the bubble's: it stays open
  await bubble.locator('.mb-popup-title').click();
  await expect(bubble).toHaveCount(1);

  await click(page, { x: 200, y: 460 });
  await expect(bubble, 'a click on the map closes it').toHaveCount(0);

  await search('41.5062, -72.5321');
  await bubble.locator('.mb-popup-title').click(); // (the keyboard on the map: Escape elsewhere is that field's own)
  await page.keyboard.press('Escape');
  await expect(bubble, 'and so does Escape').toHaveCount(0);

  await search('41.5062, -72.5321');
  await bubble.locator('.mb-popup-actions [data-act="close"]').click();
  await expect(bubble, 'and the button the app puts in it').toHaveCount(0);
  await expect(pin, 'which takes the pin with it').toHaveCount(0);
});

test('place names are drawn at their places, and go when they are switched off', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 9));
  await still(page);
  await expect.poll(() => page.evaluate(() => MB.test.placeNames().filter(n => n.shown).length),
    { message: 'the map names the places in view' }).toBeGreaterThan(0);
  const names = await page.evaluate(() => MB.test.placeNames().filter(n => n.shown));
  expect(names[0].name.length, 'a place name says something').toBeGreaterThan(0);

  expect(names[0].at, 'and sits somewhere on the map').toBeTruthy();

  await page.evaluate(() => MB.places.kinds.forEach(k => MB.places.set(k.key, false)));
  await expect.poll(() => page.evaluate(() => MB.test.placeNames().length), { message: 'switched off, they go' }).toBe(0);
});

/* ---------- what a review found: things the kit got wrong on its first round ---------- */

test('a label lying over an object never takes the click meant for the object', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', name: 'Named pin', at: { x: 420, y: 300 } });
  await tool(page, 'select');
  // the object's own name, shown on the map from Properties: an element over the pin that is not meant to be clicked
  const at = await hit(page, id);
  await click(page, at);
  await expect.poll(() => selected(page)).toMatchObject({ id });
  await page.locator('#propsBody [data-lk="show"]').check();
  await expect(page.locator('#map .mb-name-label')).toHaveCount(1);

  await click(page, { x: 200, y: 460 }); // let it go, so the click below has to find it again
  await expect.poll(() => selected(page)).toBe(null);
  await click(page, at);
  await expect.poll(() => selected(page), { message: 'the click went through the label to the pin' }).toMatchObject({ id });
});

test('a text outside the view is sized by its words as soon as the view reaches it', async ({ page }) => {
  await start(page);
  // placed a long way off, then styled - which is what opening a project does to every text it holds
  const id = await page.evaluate(() => {
    const ll = MB.test.toLatLng(400, 300);
    const f = MB.restoreFeature({ type: 'text', text: 'Words enough to measure', latlng: [ll.lat, ll.lng - 0.3], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add');
    MB.applyStyle(f, {}, { noCommit: true }); // what opening a project does to every text in it
    return f.mb.id;
  });
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng - 0.3, v.zoom); });
  await still(page);
  const b = await page.locator(`#map textarea[data-mb-text="${id}"]`).boundingBox();
  const size = { w: Math.round(b.width), h: Math.round(b.height) };
  expect(size.w, 'the box is as wide as the words, not one pixel').toBeGreaterThan(40);
  expect(size.h, 'and as tall as a line of them').toBeGreaterThan(8);
});

test('a text hidden and shown again still says what it says', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', text: 'Still here', at: { x: 500, y: 320 } });
  await page.evaluate(i => { MB.setFeatureVisible(i, false); MB.setFeatureVisible(i, true); }, id);
  await still(page);
  expect(await page.evaluate(i => MB.test.textOf(i), id), 'the words survive being hidden').toBe('Still here');
  const shown = await page.locator(`#map textarea[data-mb-text="${id}"]`).inputValue();
  expect(shown, 'and the box on the map says them').toBe('Still here');
});

test('an object taken off the map and put back outside the view is drawn in its place again', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng + 0.3, v.zoom); });
  await still(page);
  await page.evaluate(i => { MB.setFeatureVisible(i, false); MB.setFeatureVisible(i, true); }, id);
  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng - 0.3, v.zoom); });
  await still(page);
  await agrees(page, id, 'after being hidden and shown while out of view');
});

test('Escape in a field of the page is that field\'s own, not the open bubble\'s', async ({ page }) => {
  await start(page);
  const bubble = page.locator('#map .mb-popup-box');
  await page.locator('#searchInput').fill('41.5062, -72.5321');
  await page.locator('#searchInput').press('Enter');
  await expect(bubble).toHaveCount(1);
  await still(page);

  await page.locator('#projectName').click();
  await page.keyboard.press('Escape');
  await expect(bubble, 'the bubble is still open').toHaveCount(1);
});

test('a pan started on a text drags the map and never selects its words', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', text: 'Do not select me', at: { x: 500, y: 320 } });
  const at = await hit(page, id);
  const box = await page.locator('#map').boundingBox();
  const before = await page.evaluate(() => MB.test.view());
  await page.mouse.move(box.x + at.x, box.y + at.y);
  await page.mouse.down();
  await page.mouse.move(box.x + at.x + 90, box.y + at.y + 40, { steps: 8 });
  await page.mouse.up();
  await still(page);
  expect(await page.evaluate(() => String(getSelection())), 'nothing of the text is selected').toBe('');
  const after = await page.evaluate(() => MB.test.view());
  expect(Math.abs(after.lng - before.lng) + Math.abs(after.lat - before.lat), 'and the map was panned').toBeGreaterThan(0);
});

test('Shift and a click adds a shape, a text and a pin to the selection, and Delete takes all three', async ({ page }) => {
  await start(page);
  const pin = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  const text = await addFeature(page, { type: 'text', text: 'Some text', at: { x: 600, y: 450 } });
  const shape = await addFeature(page, { type: 'polygon', points: [{ x: 300, y: 520 }, { x: 380, y: 520 }, { x: 380, y: 600 }, { x: 300, y: 600 }] });
  await tool(page, 'select');

  await click(page, await hit(page, pin));
  await expect.poll(() => selected(page)).toMatchObject({ id: pin });
  await page.keyboard.down('Shift');
  await click(page, await hit(page, shape));   // drawn by the engine: it hears its click from the engine
  await click(page, await hit(page, text));    // a box of words: the press reaches it, and must not land in it
  await page.keyboard.up('Shift');
  await expect.poll(() => page.evaluate(() => MB.multi.size), { message: 'all three are selected' }).toBe(3);
  expect(await page.evaluate(() => document.activeElement.tagName), 'and the keyboard is still the map\'s').not.toBe('TEXTAREA');

  await page.keyboard.press('Delete');
  await expect.poll(() => features(page).then(f => f.length), { message: 'Delete takes all three' }).toBe(0);
});

test('Shift and a drag on the bare map still zooms to a box, before and after a Shift click on an object', async ({ page }) => {
  await start(page);
  const pin = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 } });
  await tool(page, 'select');
  const box = await page.locator('#map').boundingBox();
  const zoom = async () => (await page.evaluate(() => MB.test.view())).zoom;
  const dragBox = async (x0, y0, x1, y1) => {
    await page.keyboard.down('Shift');
    await page.mouse.move(box.x + x0, box.y + y0);
    await page.mouse.down();
    await page.mouse.move(box.x + x1, box.y + y1, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await still(page);
  };

  const before = await zoom();
  await dragBox(700, 500, 900, 620);
  expect(await zoom(), 'Shift and a drag on the bare map zooms to the box').toBeGreaterThan(before);

  await page.keyboard.down('Shift');
  await click(page, await hit(page, pin));
  await page.keyboard.up('Shift');
  const between = await zoom();
  await dragBox(600, 400, 800, 540);
  expect(await zoom(), 'and it still does after a Shift click on an object').toBeGreaterThan(between);
});
