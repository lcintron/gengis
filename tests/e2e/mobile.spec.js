// The app on a phone (this spec runs in the "mobile" project only): the side panel as a sheet over the map and, held
// sideways, as a column beside it; the map filling its area after the window changes and after the panel is resized;
// the zoom buttons out of the way and the map's own buttons large enough for a finger; drawing a rectangle with a
// finger and by tapping; and the toolbar moved to the other side. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, touchDrag, tool, features, still, addFeature } = require('./support/app');

guard(test);

// What the map holds its size to be, and what its element really is: a map told nothing of a resize goes on drawing
// for the size it had.
const fitted = page => page.evaluate(() => {
  const el = document.getElementById('map'), s = MB.test.size();
  return { map: s, element: { x: el.clientWidth, y: el.clientHeight } };
});
const boxOf = (page, sel) => page.locator(sel).boundingBox();
const sheet = page => page.locator('#sidebar');
// The map draws for exactly the element it has.
const fits = async page => { const f = await fitted(page); return f.map.x === f.element.x && f.map.y === f.element.y; };
// The panel's handle, dragged by dx, dy with a real pointer (the drag the app listens for, with its own capture).
async function dragGrip(page, dx, dy) {
  const g = await boxOf(page, '#sidebarGrip');
  const x = g.x + g.width / 2, y = g.y + g.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test('the side panel starts out of the way and opens as a sheet over the map', async ({ page }) => {
  await start(page);
  await expect(sheet(page), 'a phone opens with the map, not the panel').toBeHidden();
  const mapBox = await boxOf(page, '#map');
  const opened = await fitted(page);
  expect(opened.map, 'the map draws for the whole of its element').toEqual(opened.element);

  await page.locator('#sidebarToggle').click();
  await expect(sheet(page)).toBeVisible();
  const box = await sheet(page).boundingBox(), view = page.viewportSize();
  expect(Math.round(box.width), 'a sheet across the width of the screen').toBe(view.width);
  expect(Math.round(box.y + box.height), 'resting on the bottom of the screen').toBe(view.height);
  expect(box.height, 'more than half the screen tall').toBeGreaterThan(view.height * 0.4);

  // it lies over the map: the map is not resized under it, and still fits what it has
  expect(await boxOf(page, '#map'), 'the map keeps its place under the sheet').toEqual(mapBox);
  const sizes = await fitted(page);
  expect(sizes.map, 'and the size it draws for').toEqual(sizes.element);

  await page.locator('#sheetClose').click();
  await expect(sheet(page)).toBeHidden();
  const closed = await fitted(page);
  expect(closed.map, 'and still does with the sheet away again').toEqual(closed.element);
});

test('the bottom sheet is made taller by dragging its handle and by the arrow keys, and Home gives its height back', async ({ page }) => {
  await start(page);
  await page.locator('#sidebarToggle').click();
  const tall = async () => (await sheet(page).boundingBox()).height;
  const before = await tall();

  // the handle at the top of the sheet, dragged up (the sheet lies over the map here: nothing of the map changes
  // size with it, so this is about the sheet alone - the map refitting is the landscape test below)
  await dragGrip(page, 0, -70);
  await expect.poll(tall, { message: 'the sheet is taller than it was' }).toBeGreaterThan(before + 20);
  const dragged = await tall();

  // and moved with the arrow keys, for a keyboard
  await page.locator('#sidebarGrip').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(tall, { message: 'the keys move it too' }).toBeGreaterThan(dragged + 20);

  // Home gives the sheet its own height back
  await page.keyboard.press('Home');
  await expect.poll(async () => Math.round(await tall())).toBe(Math.round(before));
});

test('turned sideways the map is fitted to its new size, and a panel beside it takes its share', async ({ page }) => {
  await start(page);
  const portrait = await fitted(page);
  expect(portrait.map, 'upright, the map draws for its element').toEqual(portrait.element);

  // the phone turned: the window is another size and the map must follow it
  await page.setViewportSize({ width: 915, height: 412 });
  await expect.poll(() => fits(page), { message: 'the map fills its area again' }).toBe(true);
  const wide = await fitted(page);
  expect(wide.map.x, 'and that area is the width of the screen').toBeGreaterThan(portrait.map.x);

  // this wide the panel is a column beside the map, not a sheet: the map gives up the room and refits
  await page.locator('#sidebarToggle').click();
  await expect(sheet(page)).toBeVisible();
  await expect.poll(async () => (await fitted(page)).element.x, { message: 'the map is narrower beside the panel' }).toBeLessThan(wide.element.x - 100);
  await expect.poll(() => fits(page), { message: 'and draws for the width it has left' }).toBe(true);

  // the handle between them, dragged: the panel takes more of the room and the map refits to what is left of it
  const beside = (await fitted(page)).element.x;
  await dragGrip(page, -100, 0);
  await expect.poll(async () => (await fitted(page)).element.x, { message: 'the panel took more room' }).toBeLessThan(beside - 60);
  await expect.poll(() => fits(page), { message: 'and the map fits what the drag left it' }).toBe(true);

  // and the arrow keys move it the same way
  const narrowed = (await fitted(page)).element.x;
  await page.locator('#sidebarGrip').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await fitted(page)).element.x, { message: 'the keys move it too' }).toBeLessThan(narrowed - 20);
  await expect.poll(() => fits(page), { message: 'and the map fits that as well' }).toBe(true);
});

test('the scale bar\'s figures do not run into each other, flat or tilted', async ({ page }) => {
  await start(page);
  for (const pitch of [0, 20, 60]) {
    for (const zoom of [6, 13.25, 14, 14.5, 15]) {
      await page.evaluate(([z, p]) => { MB.test.setView(40, -100, z); MB.test.setCamera(0, p); }, [zoom, pitch]);
      await still(page);
      const boxes = await page.locator('.mb-scale-labels span').evaluateAll(els => els.filter(e => e.offsetWidth)
        .map(e => { const r = e.getBoundingClientRect(); return { text: e.textContent, x0: r.left, x1: r.right }; }));
      if (pitch) expect(boxes[boxes.length - 1].text, 'the end figure says the distance is about that').toMatch(/^\u2248/);
      boxes.slice(1).forEach((b, i) => expect(b.x0, `zoom ${zoom} pitch ${pitch}: "${boxes[i].text}" ends before "${b.text}" begins`).toBeGreaterThanOrEqual(boxes[i].x1));
    }
  }
});

test('the zoom buttons are out of the way on a phone, and the map\'s own buttons take a finger', async ({ page }) => {
  await start(page);
  await expect(page.locator('[data-mb-act="zoom-in"]'), 'pinching is what zooms here').toBeHidden();
  await expect(page.locator('[data-mb-act="zoom-out"]')).toBeHidden();

  // the location button is a target a finger can hit
  const locate = page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)');
  const box = await locate.boundingBox();
  expect(box.width, 'wide enough to tap').toBeGreaterThanOrEqual(40);
  expect(box.height, 'and tall enough').toBeGreaterThanOrEqual(40);
});

test('a finger drags out a rectangle, and tapping twice still draws one', async ({ page }) => {
  await start(page);
  await tool(page, 'rectangle');
  await page.evaluate(() => MB.rectDraw.setMode('corner'));

  // a finger drawn across the map: press where it starts, lift where it ends
  await touchDrag(page, { x: 120, y: 300 }, { x: 300, y: 460 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const first = (await features(page))[0];
  expect(first.type).toBe('rectangle');
  const corners = await page.evaluate(i => MB.test.vertices(i), first.id);
  const span = { w: Math.max(...corners.map(c => c.x)) - Math.min(...corners.map(c => c.x)), h: Math.max(...corners.map(c => c.y)) - Math.min(...corners.map(c => c.y)) };
  expect(Math.abs(span.w - 180), 'as wide as the finger traveled').toBeLessThanOrEqual(4);
  expect(Math.abs(span.h - 160), 'and as tall').toBeLessThanOrEqual(4);

  // And a tap, then another, draws one as it always did. The gesture above swallows the clicks of the moment after
  // it, its own lift among them, so the taps wait for that to be over: MB.drawDrag.swallow is the clock of the
  // gesture shim as it stands (js/tools.js), and whatever takes that shim over will have to offer a test something
  // of its own to wait on here.
  await page.waitForFunction(() => Date.now() > MB.drawDrag.swallow);
  const m = await boxOf(page, '#map');
  await page.touchscreen.tap(m.x + 120, m.y + 520);
  await page.touchscreen.tap(m.x + 280, m.y + 620);
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  expect((await features(page))[1].type).toBe('rectangle');
});

test('the toolbar moves to the other side of the map and takes the map\'s buttons with it', async ({ page }) => {
  await start(page);
  const map = await boxOf(page, '#map'), middle = map.x + map.width / 2;
  const toolbar = await boxOf(page, '#toolbar');
  const locate = page.locator('.mb-locate:not(.mb-locate-pinbar) a:not(.mb-locate-back)');
  expect(toolbar.x, 'the tools down the left edge to begin with').toBeLessThan(middle);
  expect((await locate.boundingBox()).x, 'and the map\'s own buttons on the right').toBeGreaterThan(middle);

  await page.locator('#sidebarToggle').click(); // the setting is in the panel, which starts out of the way here
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#interfaceSection [data-tb-side="right"]').click();
  await page.locator('#sheetClose').click();
  await expect(page.locator('#mapwrap')).toHaveClass(/tb-right/);
  await expect.poll(async () => (await boxOf(page, '#toolbar')).x, { message: 'the tools moved to the right edge' }).toBeGreaterThan(middle);
  await expect.poll(async () => (await locate.boundingBox()).x, { message: 'and the map\'s buttons to the left one' }).toBeLessThan(middle);
});

test('the long-press menu has rows for a finger and stays on the screen, the layers of "Move to layer" under their row', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { for (let i = 0; i < 6; i++) MB.createLayer('Layer ' + i); });
  await addFeature(page, { type: 'marker', at: { x: 220, y: 500 }, name: 'Pier' });
  const map = await boxOf(page, '#map');
  await page.mouse.click(map.x + 220, map.y + 495, { button: 'right' }); // (Android sends the same event for a long press)
  const menu = page.locator('.mb-ctx:not(.sub)');
  await expect(menu).toBeVisible();
  const heights = sel => menu.locator(sel).evaluateAll(l => l.map(e => e.getBoundingClientRect().height));
  expect(Math.min(...await heights('> li:not(.sep)')), 'as high as a finger needs').toBeGreaterThanOrEqual(40);
  expect(Math.max(...await heights('> li.sep')), 'and the lines between them stay lines').toBeLessThanOrEqual(1);
  const onScreen = async () => { const b = await menu.boundingBox(), v = page.viewportSize(); return b.y >= 0 && b.y + b.height <= v.height && b.x >= 0 && b.x + b.width <= v.width; };
  expect(await onScreen()).toBe(true);

  await menu.locator('> li.has-sub').tap();
  const other = menu.locator('ul.sub li', { hasText: 'Layer 3' });
  await expect(other).toBeVisible();
  expect(await onScreen(), 'the menu grew and is still all there').toBe(true);
  await other.tap();
  await expect(menu).toBeHidden();
  expect(await page.evaluate(() => { const p = MB.serializeProject(); return p.layers.find(l => l.id === p.features[0].layerId).name; })).toBe('Layer 3');
});

test('a text stays in sight when the keyboard takes the lower half of the page, wherever it was placed', async ({ page }) => {
  await start(page);
  const view = page.viewportSize();
  for (const [y, pitch] of [[130, 0], [620, 0], [620, 60]]) { // (tilted, the near ground leaves the smaller page altogether)
    await page.evaluate(p => MB.test.setCamera(0, p), pitch);
    await page.evaluate(() => MB.tools.set('text'));
    const map = await boxOf(page, '#map');
    await page.touchscreen.tap(map.x + 220, map.y + y);
    const box = page.locator('#map textarea[data-mb-text]').last();
    await expect(box).toBeFocused();
    await page.keyboard.type('Harbor');
    await page.setViewportSize({ width: view.width, height: Math.round(view.height * 0.62) }); // (what the keyboard does in the app)
    await expect.poll(async () => {
      const b = await box.boundingBox(), m = await boxOf(page, '#map'), h = await boxOf(page, '#toolHint');
      return b.y >= Math.max(m.y, h ? h.y + h.height : 0) && b.y + b.height <= m.y + m.height;
    }, { message: `placed at ${y}, tilted ${pitch}` }).toBe(true);
    // moved by what was missing and no further: just inside the edge it had gone over
    const b = await box.boundingBox(), m = await boxOf(page, '#map'), h = await boxOf(page, '#toolHint');
    const edge = y < 300 ? b.y - (h ? h.y + h.height : m.y) : m.y + m.height - (b.y + b.height);
    if (!pitch) expect(edge, 'placed at ' + y).toBeLessThan(y < 300 ? 20 : 110); // (above the credits at the lower edge)
    await expect(box, 'and is still written in').toBeFocused();
    await page.evaluate(() => MB.tools.set('select'));
    await page.setViewportSize(view);
    await expect.poll(() => fits(page)).toBe(true);
  }
});

test('the menu that hangs from a button is closed by what the Android back button asks', async ({ page }) => {
  await start(page);
  await page.locator('#terrainBtn').tap();
  await expect(page.locator('#terrainMenu')).toBeVisible();
  expect(await page.evaluate(() => MB.closeFlyout()), 'there was one').toBe(true);
  await expect(page.locator('#terrainMenu')).toBeHidden();
  expect(await page.evaluate(() => MB.closeFlyout()), 'and now there is none').toBe(false);
});

test('page text is not selected by touch, but fields and what is there to be copied are', async ({ page }) => {
  await start(page);
  // (a double click stands in for the long press, which selects a word on a phone and does nothing in this browser)
  const pick = async sel => {
    const l = page.locator(sel).first();
    await l.scrollIntoViewIfNeeded();
    await l.dblclick();
    return page.evaluate(() => { const s = getSelection().toString().trim(); getSelection().removeAllRanges(); return s; });
  };
  expect(await pick('#projectName'), 'a field').not.toBe('');
  await addFeature(page, { type: 'line', points: [{ x: 120, y: 200 }, { x: 300, y: 260 }] });
  const map = await boxOf(page, '#map');
  await page.touchscreen.tap(map.x + 210, map.y + 230); // (picking it opens the panel)
  const values = page.locator('#propMeasure > div > span:last-child');
  await expect(values, 'length and position').toHaveCount(2);
  for (const i of [1, 2]) expect(await pick(`#propMeasure > div:nth-child(${i}) > span:last-child`), 'a measurement: no command copies it').not.toBe('');
  await page.locator('#sheetClose').click();
  await page.evaluate(() => MB.ui.menuAction('about'));
  await expect(page.locator('#aboutDialog')).toBeVisible();
  expect(await pick('#aboutTitle'), 'the words of a dialog').toBe('');
  expect(await pick('#aboutVersion'), 'the version, for a report').not.toBe('');
  expect(await pick('#aboutDialog code'), 'an address to be used').not.toBe('');
});

// A text of so many lines written in the middle of the map, and the page made as small as the keyboard leaves it.
// Where the box stands on the map then, and the line being written (the caret is at the end).
async function writeLines(page, lines) {
  await page.evaluate(() => MB.tools.set('text'));
  const s = (await fitted(page)).map, map = await boxOf(page, '#map');
  await page.touchscreen.tap(map.x + Math.round(s.x / 2), map.y + Math.round(s.y / 2));
  const box = page.locator('#map textarea[data-mb-text]').last();
  await expect(box).toBeFocused();
  for (let i = 1; i <= lines; i++) { await page.keyboard.type('Line ' + i); if (i < lines) await page.keyboard.press('Enter'); }
  return box;
}
const settled = page => page.evaluate(() => new Promise(done => { let n = 6; const next = () => (n-- ? requestAnimationFrame(next) : done()); next(); }));
const placed = async (page, box, lines) => {
  const b = await box.boundingBox(), m = await boxOf(page, '#map'), h = await boxOf(page, '#toolHint');
  return { top: b.y - m.y, end: b.y + b.height - m.y, line: b.height / lines, hint: h ? h.y + h.height - m.y : 0, map: m.height };
};

test('of a text taller than the room the keyboard leaves, the line being written is in sight', async ({ page }) => {
  await start(page);
  const phone = page.viewportSize();
  for (const [width, height, small, lines, fit] of [[839, 412, 215, 5, true], [839, 412, 215, 8, false], [839, 412, 127, 3, false], [412, 839, 509, 20, true], [412, 839, 509, 24, false]]) {
    const name = `${lines} lines, ${width}x${height}`;
    await page.setViewportSize({ width, height });
    await expect.poll(() => fits(page)).toBe(true);
    const box = await writeLines(page, lines);
    // (in three steps, as a keyboard slides in)
    for (const h of [height - Math.round((height - small) / 3), height - Math.round((height - small) / 1.5), small]) await page.setViewportSize({ width, height: h });
    await expect.poll(() => fits(page)).toBe(true);
    await settled(page);
    const p = await placed(page, box, lines);
    expect(p.end, name + ': the last line is on the map').toBeLessThanOrEqual(p.map);
    expect(p.end - p.line, name).toBeGreaterThanOrEqual(0);
    if (fit) expect(Math.abs(p.top - p.hint - 8), name + ': all of it fits, from under the hint').toBeLessThan(3);
    else expect(p.top, name + ': its top gives way').toBeLessThan(p.hint);
    // with the caret in the first line it is the top that shows (from the middle of the map again)
    await page.setViewportSize({ width, height });
    await expect.poll(() => fits(page)).toBe(true);
    await settled(page);
    const b = await box.boundingBox(), m = await boxOf(page, '#map');
    await page.evaluate(c => { const ll = MB.test.toLatLng(c.x, c.y); MB.test.setView(ll.lat, ll.lng, 14); }, { x: b.x + b.width / 2 - m.x, y: b.y + b.height / 2 - m.y });
    await box.evaluate(t => t.setSelectionRange(0, 0));
    await settled(page);
    await page.setViewportSize({ width, height: small });
    await expect.poll(() => fits(page)).toBe(true);
    await settled(page);
    const first = await placed(page, box, lines);
    expect(first.top, name + ', the caret at the start').toBeGreaterThanOrEqual(first.hint - 1);
    expect(first.top + first.line, name).toBeLessThanOrEqual(first.map);
    await page.evaluate(() => { MB.tools.set('select'); MB.newProject(); }); // (the next is written in the same place)
  }
  await page.setViewportSize(phone);
});

test('of a text turned upside down, taller than the room, the line being written is in sight', async ({ page }) => {
  await start(page);
  const phone = page.viewportSize();
  await page.setViewportSize({ width: 412, height: 839 });
  await expect.poll(() => fits(page)).toBe(true);
  await page.evaluate(() => {
    const s = MB.test.size(), ll = MB.test.toLatLng(s.x / 2, s.y / 2), text = Array.from({ length: 24 }, (_, i) => 'Line ' + (i + 1)).join('\n');
    const f = MB.restoreFeature({ type: 'text', latlng: [ll.lat, ll.lng], text, rotation: 180, style: MB.deepClone(MB.currentStyle) });
    MB.commit('add');
    MB.test.focusText(f.mb.id);
  });
  const box = page.locator('#map textarea[data-mb-text]');
  await expect(box).toBeFocused();
  await box.evaluate(t => t.setSelectionRange(t.value.length, t.value.length));
  await settled(page);
  await page.setViewportSize({ width: 412, height: 509 });
  await expect.poll(() => fits(page)).toBe(true);
  await settled(page);
  const p = await placed(page, box, 24);
  expect(p.top, 'the last line, which is at the top').toBeGreaterThanOrEqual(p.hint - 1);
  expect(p.top + p.line).toBeLessThanOrEqual(p.map);
  await page.setViewportSize(phone);
});

test('a text the map was moved away from does not pull it back when the page changes size', async ({ page }) => {
  await start(page);
  const phone = page.viewportSize(), small = { width: phone.width, height: Math.round(phone.height * 0.62) };
  const box = await writeLines(page, 1);
  await page.setViewportSize(small);
  await expect.poll(() => fits(page)).toBe(true);
  await settled(page);
  const at = () => page.evaluate(() => { const v = MB.test.view(); return [v.lat, v.lng]; });
  // moved to a place two screens away, the keyboard still in the text
  await page.evaluate(() => { const c = MB.test.toLatLng(200, 1000); MB.test.setView(c.lat, c.lng, 14); });
  await settled(page);
  await expect(box, 'still written in').toBeFocused();
  const there = await at();
  await page.setViewportSize(phone); // the keyboard put away
  await expect.poll(() => fits(page)).toBe(true);
  await settled(page);
  expect(await at(), 'larger').toEqual(there);
  await page.setViewportSize(small); // and there again
  await expect.poll(() => fits(page)).toBe(true);
  await settled(page);
  expect(await at(), 'smaller, with the text out of view').toEqual(there);
});
