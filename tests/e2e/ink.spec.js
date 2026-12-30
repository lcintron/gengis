// Annotation ink in a real browser: Shift and a drag of the mouse write on the map, into an "Annotations" layer of
// its own, in the width and color the options above the map are set to; the eraser wipes what it passes over and cuts
// a stroke it crosses in two; and a hidden or locked Annotations layer is said so. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, dblclick, drag, tool, features, steps, near, still, view } = require('./support/app');

guard(test);

const inks = async page => (await features(page)).filter(f => f.type === 'ink');
const lastStep = page => page.evaluate(() => (MB.history.undo[MB.history.undo.length - 1] || {}).label);
const vertices = (page, id) => page.evaluate(i => MB.test.vertices(i), id);
const layerNameOf = (page, f) => page.evaluate(id => (MB.getLayer(id) || {}).name, f.layerId);
// The annotation options sit where a tool's instructions go, above the map.
const tip = (page, name) => page.locator(`#toolHint .ink-tip[data-tip="${name}"]`);
const width = (page, i) => page.locator(`#toolHint .ink-size[data-size="${i}"]`);
const color = (page, hex) => page.locator(`#toolHint .ink-color[data-color="${hex}"]`);
// A stroke, as the stylus-less user draws one: Shift held while the mouse is dragged across the map.
const write = (page, from, to) => drag(page, from, to, { steps: 16, modifiers: ['Shift'] });
// The Annotations layer's own row in the panel.
const row = page => page.locator('#layerScroll .layer-node', { hasText: 'Annotations' }).locator('.layer-item');

// Two marks of a stylus in one place, as the browser sends them: the pen's own pointer events, and then the mouse
// events a page is given for a pointer that has a place of its own - the double-click among them, which is what the
// map zooms on. They are sent to whatever is drawn at that point, which is where the map listens for them.
async function penTwice(page, p) {
  const box = await page.locator('#map').boundingBox();
  await page.evaluate(([b, a]) => {
    const where = { clientX: b.x + a.x, clientY: b.y + a.y, bubbles: true, cancelable: true, composed: true };
    const el = document.elementFromPoint(where.clientX, where.clientY) || document.getElementById('map');
    const pen = (t, buttons) => el.dispatchEvent(new PointerEvent(t, Object.assign({}, where, { pointerId: 9, pointerType: 'pen', isPrimary: true, button: 0, buttons })));
    const mouse = (t, detail) => el.dispatchEvent(new MouseEvent(t, Object.assign({}, where, { button: 0, buttons: 0, detail })));
    pen('pointerdown', 1); pen('pointerup', 0); mouse('click', 1);
    pen('pointerdown', 1); pen('pointerup', 0); mouse('click', 2);
    mouse('dblclick', 2);
  }, [{ x: box.x, y: box.y }, p]);
}

test('Shift and a drag write a stroke into an Annotations layer of its own, as one step', async ({ page }) => {
  await start(page);
  const before = await steps(page);
  await tool(page, 'annotate');
  await write(page, { x: 320, y: 300 }, { x: 560, y: 380 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);

  const one = (await inks(page))[0];
  expect(one, 'the stroke is an object of the project').toBeTruthy();
  expect(await layerNameOf(page, one), 'on a layer the tool made for it').toBe('Annotations');
  expect(await steps(page), 'one undo step').toBe(before + 1);
  expect(await lastStep(page)).toBe('annotate');

  // it runs from where the drag began to where it ended (its middle points are thinned away, the ends are not)
  const vs = await vertices(page, one.id);
  expect(vs.length, 'drawn as a line of its own').toBeGreaterThan(1);
  expect(near(vs[0], { x: 320, y: 300 }, 3), 'it starts where the drag did').toBe(true);
  expect(near(vs[vs.length - 1], { x: 560, y: 380 }, 3), 'and ends where the drag did').toBe(true);

  // and the plain mouse still moves the map instead of drawing
  const n = (await features(page)).length;
  await drag(page, { x: 320, y: 420 }, { x: 420, y: 460 });
  expect((await features(page)).length, 'a drag with no Shift held draws nothing').toBe(n);
});

test('the pen and the highlighter write in the width and color chosen above the map', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');

  // the pen at its broadest, in a blue of the palette (its own default is a medium red)
  await width(page, 3).click();
  await color(page, '#1e88e5').click();
  await write(page, { x: 300, y: 280 }, { x: 520, y: 280 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect((await inks(page))[0].style).toMatchObject({ ink: 'pen', weight: 6, color: '#1e88e5', opacity: 1 });

  // the highlighter: wide, see-through, and a neon palette of its own
  await tip(page, 'highlighter').click();
  await expect(tip(page, 'highlighter')).toHaveClass(/active/);
  await width(page, 2).click();
  await write(page, { x: 300, y: 360 }, { x: 520, y: 360 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  expect((await inks(page))[1].style).toMatchObject({ ink: 'highlighter', weight: 24, color: '#faff00', opacity: 0.45 });

  // each tip keeps its own width and color: back to the pen, it is the broad blue again
  await tip(page, 'pen').click();
  await write(page, { x: 300, y: 440 }, { x: 520, y: 440 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 3);
  expect((await inks(page))[2].style).toMatchObject({ ink: 'pen', weight: 6, color: '#1e88e5' });
});

test('the eraser cuts a stroke it crosses in two, as one step', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  await write(page, { x: 300, y: 320 }, { x: 600, y: 320 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  const whole = (await inks(page))[0];

  const before = await steps(page);
  await tip(page, 'eraser').click();
  await write(page, { x: 450, y: 270 }, { x: 450, y: 370 }); // straight across the middle of the stroke
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);

  const left = await inks(page);
  expect(left.length, 'what the eraser passed over is gone, and the two ends are left').toBe(2);
  expect(left.some(f => f.id === whole.id), 'the stroke it cut is no longer there').toBe(false);
  expect(await steps(page), 'the wipe is one undo step').toBe(before + 1);
  expect(await lastStep(page)).toBe('erase');

  // the two pieces lie either side of the gap the eraser left (how far each reaches is measured over its points, so
  // that each has some is asked first: a piece with none would read as reaching nowhere and satisfy both)
  const ends = await Promise.all(left.map(f => vertices(page, f.id)));
  ends.forEach((vs, i) => expect(vs.length, 'piece ' + i + ' is a stroke of its own').toBeGreaterThan(1));
  const spans = ends.map(vs => ({ x0: Math.min(...vs.map(v => v.x)), x1: Math.max(...vs.map(v => v.x)) })).sort((a, b) => a.x0 - b.x0);
  expect(spans[0].x1, 'the first piece stops before the eraser').toBeLessThan(445);
  expect(spans[1].x0, 'and the second starts after it').toBeGreaterThan(455);

  // one undo puts the stroke back whole
  await page.evaluate(() => MB.undo());
  const back = await inks(page);
  expect(back.length).toBe(1);
  expect(back[0].id).toBe(whole.id);

  // and a stroke the eraser is taken along the whole of is wiped out
  await page.evaluate(() => MB.redo());
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  await write(page, { x: 300, y: 320 }, { x: 440, y: 320 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect((await inks(page)).length, 'what the eraser passed along the whole of is gone').toBe(1);
});

test('the eraser wipes what it passes over whichever way the map is turned', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  for (const [bearing, pitch] of [[90, 0], [180, 0], [-90, 0], [40, 40]]) {
    await page.evaluate(c => MB.test.setCamera(c[0], c[1]), [bearing, pitch]);
    await still(page);
    await tip(page, 'pen').click();
    await write(page, { x: 380, y: 280 }, { x: 580, y: 400 });
    await page.waitForFunction(() => MB.serializeProject().features.length === 1);
    await tip(page, 'eraser').click();
    await write(page, { x: 480, y: 290 }, { x: 480, y: 390 }); // across the middle of the stroke
    expect((await inks(page)).length, `bearing ${bearing} pitch ${pitch}: cut in two`).toBe(2);
    // and a wipe that passes nowhere near them leaves both alone
    await write(page, { x: 600, y: 280 }, { x: 600, y: 330 });
    expect((await inks(page)).length, `bearing ${bearing} pitch ${pitch}: the pieces are left alone`).toBe(2);
    await page.evaluate(() => MB.serializeProject().features.forEach(f => MB.removeFeature(f.id)));
  }
});

test('two quick marks in one place never zoom the map, and a plain double-click still does', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  const zoom = (await view(page)).zoom;

  // two marks of the mouse, as fast as it can send them: to the map the second is a double-click
  const q = await at(page, { x: 400, y: 300 });
  await page.keyboard.down('Shift');
  await page.mouse.dblclick(q.x, q.y);
  await page.keyboard.up('Shift');
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  await still(page);
  expect((await view(page)).zoom, 'two marks of the mouse leave the map where it was').toBe(zoom);

  // and two marks of a stylus, which has no Shift to hold
  await penTwice(page, { x: 540, y: 360 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 4);
  await still(page);
  expect((await view(page)).zoom, 'and so do two marks of a stylus').toBe(zoom);
  expect((await inks(page)).length, 'each mark is a stroke of its own').toBe(4);

  // a plain double-click is nobody's mark: it zooms, in this tool and in the next
  await dblclick(page, { x: 320, y: 430 });
  await page.waitForFunction(z => MB.test.view().zoom === z + 1, zoom);
  expect((await inks(page)).length, 'and it writes nothing').toBe(4);
  await tool(page, 'select');
  await dblclick(page, { x: 320, y: 430 });
  await page.waitForFunction(z => MB.test.view().zoom === z + 2, zoom);
});

test('two quick marks a locked layer refuses leave the map where it was as well', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  await write(page, { x: 300, y: 300 }, { x: 420, y: 330 }); // one stroke, so there is an Annotations layer to lock
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  await row(page).locator('[data-act="lock"]').click();
  await page.waitForFunction(() => MB.state.layers.some(l => l.name === 'Annotations' && l.locked));
  // the stroke above has given the map its double-click zoom back: what follows stands on the refused marks alone
  await page.waitForFunction(() => !MB.ink.zoomHeld);

  const zoom = (await view(page)).zoom;
  const q = await at(page, { x: 520, y: 400 });
  await page.keyboard.down('Shift');
  await page.mouse.dblclick(q.x, q.y);
  await expect(page.locator('#mb-toast.show')).toContainText('unlock it to annotate');
  await still(page);
  expect((await view(page)).zoom, 'a mark the layer refuses is still a mark of this tool\'s').toBe(zoom);

  // and again with the second of them held down a good while: a refused mark is over when it is let go, not on a
  // clock that starts when it was made (the click counts are what make the browser call the second one a
  // double-click, as it does when two marks come quickly)
  await page.mouse.move(q.x, q.y);
  await page.mouse.down({ clickCount: 1 }); await page.mouse.up({ clickCount: 1 });
  await page.mouse.down({ clickCount: 2 });
  await page.waitForTimeout(700);
  await page.mouse.up({ clickCount: 2 });
  await page.keyboard.up('Shift');
  await still(page);
  expect((await view(page)).zoom, 'however long the second one was held').toBe(zoom);
  expect((await inks(page)).length, 'and nothing was written on the locked layer').toBe(1);
});

test('a tool chosen in the middle of a mark does not take the click that ends it', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  const q = await at(page, { x: 380, y: 300 });
  await page.keyboard.down('Shift');
  await page.mouse.move(q.x, q.y);
  await page.mouse.down();
  await page.mouse.move(q.x + 60, q.y + 20, { steps: 6 });
  await page.keyboard.press('d'); // the measuring tool, with the button still down
  await page.waitForFunction(() => MB.tools.current === 'measure-distance');
  await page.waitForTimeout(800); // and the button held a good while longer: the release is what ends the mark
  await page.mouse.up();
  await page.keyboard.up('Shift');

  expect(await page.evaluate(() => MB.measure.pts.length), 'the release is not the measurement\'s first point').toBe(0);
  expect((await inks(page)).length, 'and the mark it interrupted is given up').toBe(0);
  // and the measuring tool really is in hand: the next click is its first point
  await click(page, { x: 300, y: 430 });
  await page.waitForFunction(() => MB.measure.pts.length === 1);
});

test('a hidden Annotations layer is shown again to be written on, and a locked one refuses with a notice', async ({ page }) => {
  await start(page);
  await tool(page, 'annotate');
  await write(page, { x: 300, y: 300 }, { x: 520, y: 300 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);

  // hidden, then written on again: the layer comes back rather than the stroke going nowhere
  await row(page).locator('[data-act="vis"]').click();
  await page.waitForFunction(() => MB.state.layers.some(l => l.name === 'Annotations' && !l.visible));
  await write(page, { x: 300, y: 380 }, { x: 520, y: 380 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  await expect(page.locator('#mb-toast.show')).toContainText('was hidden: it is shown again');
  expect(await page.evaluate(() => MB.state.layers.some(l => l.name === 'Annotations' && l.visible))).toBe(true);
  expect(await page.evaluate(i => MB.test.onMap(i), (await inks(page))[1].id)).toBe(true);

  // locked: nothing is added, and the notice says which lock it is
  await row(page).locator('[data-act="lock"]').click();
  await page.waitForFunction(() => MB.state.layers.some(l => l.name === 'Annotations' && l.locked));
  await write(page, { x: 300, y: 440 }, { x: 520, y: 440 });
  await expect(page.locator('#mb-toast.show')).toContainText('is locked: unlock it to annotate');
  expect((await inks(page)).length, 'nothing is written on a locked layer').toBe(2);

  // and its strokes cannot be erased either
  await tip(page, 'eraser').click();
  await write(page, { x: 400, y: 260 }, { x: 400, y: 420 });
  await expect(page.locator('#mb-toast.show')).toContainText('unlock it to erase');
  expect((await inks(page)).length, 'and nothing is erased from it').toBe(2);
});
