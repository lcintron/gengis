// Text objects in a real browser: a text on a hidden layer keeps its words across a reload, placing a text and
// writing in it is one undo step, a box left empty leaves no trace, and a text the user empties is removed cleanly
// (never kept as an object off the map). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, steps, addFeature, selected, tool } = require('./support/app');

guard(test);

const box = page => page.locator('#map textarea[data-mb-text]');
const texts = page => page.evaluate(() => MB.serializeProject().features.filter(f => f.type === 'text').map(f => f.text));
const objects = page => page.evaluate(() => MB.test.objects()); // drafts and all: a box left behind would count
const onMap = page => page.evaluate(() => MB.test.ids().filter(id => MB.test.onMap(id)).length);
// the texts of the project as the project store has it saved (not the live one)
const saved = page => page.evaluate(async () => {
  const rec = await MB.projects.get(MB.state.projectId);
  return ((rec && rec.data && rec.data.features) || []).filter(f => f.type === 'text').map(f => f.text);
});

// The Text tool, a click on the map, the words typed into the box it opens there, then the Select tool (the click
// that ends the typing).
async function placeText(page, words, end) {
  // (the tool button toggles: it is only clicked when Text is not the tool already)
  if (await page.evaluate(() => MB.tools.current) !== 'text') await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page).last()).toBeFocused();
  if (words) await page.keyboard.type(words);
  if (end === 'escape') await page.keyboard.press('Escape');
  else if (end === 'map') await page.locator('#map').click({ position: { x: 560, y: 420 } });
  else await page.locator('[data-tool="select"]').click();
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
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  await page.waitForFunction(() => MB.test.objects() === 1);
  expect(await texts(page), 'rebuilt with the layer hidden: the words are kept').toEqual(['Hello world']);

  await eye(page).click(); // shown again: the box on the map says them too
  await expect(box(page)).toHaveValue('Hello world');
  expect(await texts(page)).toEqual(['Hello world']);
});

test('a text that is already empty is left alone when the user clicks away from it', async ({ page }) => {
  await start(page);
  // an empty text as older projects hold them: selected, written in, and left as it was
  await page.evaluate(() => {
    const c = MB.test.toLatLng(400, 300);
    const f = MB.restoreFeature({ type: 'text', latlng: [c.lat, c.lng], text: '', style: MB.deepClone(MB.currentStyle) });
    MB.commit('add text');
    MB.test.focusText(f.mb.id);
  });
  await expect(box(page)).toBeFocused();
  const before = await steps(page);
  await page.locator('#map').click({ position: { x: 520, y: 400 } }); // clicked away from it
  expect(await objects(page), 'an empty text that was already empty is not deleted').toBe(1);
  expect(await texts(page)).toEqual(['']);
  await expect(box(page)).not.toBeFocused();
  expect(await steps(page), 'and nothing is saved for it').toBe(before);
});

test('a text written in and then emptied is removed cleanly: one undo brings its words back', async ({ page }) => {
  await start(page);
  await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('a');
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'text')); // the commit a moment after the typing
  const withText = await steps(page);
  expect(await texts(page)).toEqual(['a']);

  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600); // more than the wait a commit of typing takes
  await page.locator('[data-tool="select"]').click(); // clicked away
  expect(await objects(page), 'the emptied text is gone, not kept as an object off the map').toBe(0);
  expect(await texts(page)).toEqual([]);
  await expect(page.locator('#mb-toast.show')).toContainText('Undo brings it back');

  await page.evaluate(() => MB.undo());
  expect(await texts(page), 'one undo brings the words back').toEqual(['a']);
  expect(await steps(page)).toBe(withText);
  expect(await onMap(page), 'and it is on the map again, not an object hidden from view').toBe(1);
});

test('a save landing between a new text\'s first character and its commit saves nothing of the box', async ({ page }) => {
  await start(page);
  await placeText(page, 'First');
  await page.evaluate(() => MB.projects.flush());
  const before = await steps(page);

  // another box, with a save due: the map is panned so one is scheduled, then a character is typed in the box
  await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 480, y: 300 } });
  await expect(box(page).last()).toBeFocused();
  await page.evaluate(() => { MB.autosave('view'); });
  await page.keyboard.type('x');
  await page.evaluate(() => MB.projects.save()); // the save lands before the commit of the typing
  expect(await saved(page), 'the box being written in is no part of what is saved').toEqual(['First']);

  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  expect(await objects(page), 'the box is gone').toBe(1);
  expect(await texts(page)).toEqual(['First']);
  expect(await steps(page), 'and nothing of it reached history').toBe(before);
  await page.evaluate(() => MB.projects.flush());
  expect(await saved(page), 'nor the saved project').toEqual(['First']);
});

test('a save while an emptied box still has the keyboard does not save the text blank', async ({ page }) => {
  await start(page);
  await placeText(page, 'hello');
  await page.evaluate(() => MB.projects.flush());

  // back into the box, cleared, and a save lands while the keyboard is still in it
  await page.evaluate(() => MB.test.focusText(MB.test.ids()[0]));
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600); // longer than the wait a commit of typing takes
  await page.evaluate(() => { MB.autosave('view'); return MB.projects.save(); });
  expect(await saved(page), 'a box being written in that holds nothing is not blank yet').toEqual(['hello']);
  expect(await texts(page)).toEqual(['hello']);

  // and leaving the box is what decides: emptied on purpose, so the text goes
  await page.locator('[data-tool="select"]').click();
  expect(await objects(page)).toBe(0);
  await page.evaluate(() => MB.projects.flush());
  expect(await saved(page)).toEqual([]);
});

test('clicking inside a text just written in still leaves the blur rule to the app', async ({ page }) => {
  await start(page);
  // "Continue drawing" off: the Text tool hands over to Select as soon as the box is placed
  await page.evaluate(() => { MB.state.continueDrawing = false; });
  await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('abc');
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'text'));

  expect(await selected(page), 'just written, and not picked').toBe(null);
  await box(page).click(); // a click inside the box: the text is picked and stays in edit mode, keyboard and all
  expect(await selected(page), 'the first click picks it').toMatchObject({ type: 'text' });
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.locator('[data-tool="select"]').click(); // clicked away
  expect(await objects(page), 'emptied and left: gone, not kept blank in the project').toBe(0);
  await expect(page.locator('#mb-toast.show')).toContainText('Undo brings it back');
  await page.evaluate(() => MB.undo());
  expect(await texts(page), 'one undo brings it back').toEqual(['abc']);
});

test('undo and redo with a text selected and the keyboard in Properties keep history whole', async ({ page }) => {
  await start(page);
  await placeText(page, 'Note');
  await page.evaluate(() => {
    const c = MB.test.toLatLng(400, 300);
    MB.restoreFeature({ type: 'marker', latlng: [c.lat + 0.01, c.lng], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker');
  });


  // the text selected, then clicked into (the first click selects it: the keyboard stays out of a box that is not
  // being edited yet), then Bold pressed in Properties - which takes the keyboard out of the box again
  await box(page).click();
  await box(page).click();
  await expect(box(page)).toBeFocused();
  await page.locator('#tab-layers [data-toggle="textBold"]').click();
  await page.waitForFunction(() => MB.history.undo.some(h => h.label === 'style'));
  const styled = await steps(page);

  await page.keyboard.press('Control+z');
  expect(await steps(page), 'one step taken back, and none added').toBe(styled - 1);
  await expect(page.locator('#redoBtn')).toBeEnabled();
  await page.keyboard.press('Control+y');
  expect(await steps(page), 'and redone').toBe(styled);
  // the steps before it are all still there
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await steps(page)).toBe(styled - 2);
  expect(await objects(page), 'the marker step was undone, and nothing else').toBe(1);
  expect(await texts(page), 'the text itself is untouched').toEqual(['Note']);
});

test('Undo with the keyboard in the Name field undoes the step before, with the rename kept whole', async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const c = MB.test.toLatLng(400, 300);
    MB.restoreFeature({ type: 'marker', latlng: [c.lat, c.lng], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker 1');
    MB.restoreFeature({ type: 'marker', latlng: [c.lat + 0.01, c.lng + 0.01], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker 2');
  });
  // the second marker picked in the object list, which opens its properties
  await page.locator('#layerScroll .obj-item').first().click();
  await page.locator('#propName').click();
  await page.keyboard.type('Alpha'); // typed, with the field never left
  await page.locator('#undoBtn').click();
  expect(await objects(page), 'both markers are still there').toBe(2);
  expect(await page.evaluate(() => MB.serializeProject().features.length)).toBe(2);
  // leaving the field saved the rename as a step of its own, and the Undo took that step back - no more
  await expect(page.locator('#redoBtn')).toBeEnabled();
  await page.locator('#redoBtn').click();
  const names = await page.evaluate(() => MB.serializeProject().features.map(f => f.name));
  expect(names.filter(n => n === 'Alpha').length, 'the rename is whole, and redo puts it back').toBe(1);
  expect(await objects(page)).toBe(2);
});

test('choosing Text again before the pointer crosses the map leaves no cursor marker behind', async ({ page }) => {
  await start(page);
  await placeText(page, 'x'); // ends on the Select tool button, so the pointer never crossed the map again
  await page.locator('[data-tool="text"]').click(); // armed, with its cursor marker
  await page.mouse.move(400, 300); // onto the map: the tool's pending re-arm lands here
  await page.mouse.move(420, 320);
  expect(await page.evaluate(() => MB.test.drawCursors()), 'one cursor marker, not one left on the map for good').toBe(1);
});

test('the Text tool waits while its layer is hidden: the click says so and leaves nothing behind', async ({ page }) => {
  await start(page);
  await eye(page).click(); // the project's only layer hidden: a text box there could never be typed in
  await page.locator('[data-tool="text"]').click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(page.locator('#mb-toast.show')).toContainText('is hidden');
  expect(await objects(page), 'nothing is added while the layer is hidden').toBe(0);
  await expect(box(page)).toHaveCount(0);

  // shown again: the tool draws where it waited
  await eye(page).click();
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('Now');
  await page.locator('[data-tool="select"]').click();
  expect(await texts(page)).toEqual(['Now']);
});

test('placing a text and writing in it is one undo step; a box left empty leaves no trace', async ({ page }) => {
  await start(page);
  const before = await steps(page);
  await placeText(page, 'One step');
  expect(await texts(page)).toEqual(['One step']);
  expect(await steps(page), 'placing it and writing in it is one step').toBe(before + 1);

  await page.evaluate(() => MB.undo());
  expect(await objects(page), 'one undo took the whole text away, with no empty box left').toBe(0);
  expect(await texts(page)).toEqual([]);
  await page.evaluate(() => MB.redo());
  expect(await texts(page), 'redo brings it back with its words').toEqual(['One step']);

  // a box placed and given up on, however the user leaves it: gone, with nothing added to the project or to history
  for (const end of ['select', 'map', 'escape']) {
    const now = await steps(page);
    await placeText(page, '', end);
    // with the Text tool still armed, the click on the map that ends one box opens another where it landed: Escape
    // leaves that one too, and it leaves no trace either
    if (end === 'map') { await page.keyboard.press('Escape'); await page.locator('[data-tool="select"]').click(); }
    expect(await objects(page), 'given up with ' + end + ': no object left').toBe(1);
    expect(await texts(page)).toEqual(['One step']);
    expect(await steps(page)).toBe(now);
    await expect(box(page)).toHaveCount(1); // (the one that holds "One step")
  }
});

test('a text picked from the Layers list keeps the keyboard off its words: letters pick tools, Backspace deletes it', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'text', text: 'Hello', at: { x: 400, y: 300 } });
  const row = page.locator('#layerScroll .obj-item').first();
  const picked = () => page.evaluate(() => MB.selected && MB.selected.mb.id);
  const armed = () => page.evaluate(() => MB.tools.current);

  await row.click();
  expect(await picked()).toBe(id);
  await expect(box(page), 'picked, and not written in').not.toBeFocused();
  await page.keyboard.press('l');
  expect(await armed(), 'L is the Line tool').toBe('line');
  expect(await texts(page), 'and nothing was typed into the text').toEqual(['Hello']);

  // a copy is picked as well, and so is a text that is unlocked
  await tool(page, 'select');
  await row.click();
  await page.keyboard.press('Control+d');
  expect(await objects(page)).toBe(2);
  await expect(page.locator('#map textarea:focus')).toHaveCount(0);
  await page.keyboard.press('Backspace');
  expect(await texts(page), 'Backspace takes the copy, and no letter').toEqual(['Hello']);

  // "Edit text" is what asks for the keyboard, and so does a click in the words
  await box(page).click({ button: 'right' });
  await page.locator('.mb-ctx:not(.sub) li', { hasText: 'Edit text' }).click();
  await expect(box(page), 'Edit text: the caret is in the words').toBeFocused();
  await page.keyboard.press('Escape');
  await box(page).click();
  await expect(box(page), 'and so it is after a click in them').toBeFocused();
});

test('a text being written in is still written in after a switch to another window and back', async ({ page }) => {
  await start(page);
  await tool(page, 'text');
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('Hel');
  // what the browser does when the window loses the keyboard: a blur on the box, which stays the active element
  // (a test's own page always has the keyboard, so there is no other window to switch to)
  await page.evaluate(() => {
    document.activeElement.dispatchEvent(new FocusEvent('blur'));
    if (document.activeElement.tagName === 'TEXTAREA') document.activeElement.dispatchEvent(new FocusEvent('focus'));
  });
  await page.keyboard.type('lo');
  await tool(page, 'select');
  expect(await texts(page), 'the letters went into the words, not to the tools').toEqual(['Hello']);

  // a box still empty waits as well: the words that belong in it may be what the other window is for
  await tool(page, 'text');
  await page.locator('#map').click({ position: { x: 480, y: 360 } });
  await expect(page.locator('#map textarea:focus')).toHaveCount(1);
  await page.evaluate(() => {
    document.activeElement.dispatchEvent(new FocusEvent('blur'));
    if (document.activeElement.tagName === 'TEXTAREA') document.activeElement.dispatchEvent(new FocusEvent('focus'));
  });
  await page.keyboard.type('Pasted');
  await tool(page, 'select');
  expect((await texts(page)).sort()).toEqual(['Hello', 'Pasted']);
});

test('with the Text tool still in hand, a click in the box being written in is the caret\'s: no second text', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { MB.state.continueDrawing = true; });
  await tool(page, 'text');
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await page.keyboard.type('Hello there');
  await page.waitForTimeout(500);
  await box(page).click();
  await expect(box(page)).toBeFocused();
  expect(await objects(page), 'the click placed nothing').toBe(1);
  expect(await selected(page), 'and picked nothing: the tool draws').toBe(null);
});

test('hiding or deleting the layer a text is being written on, and opening a project then, lose nothing and break nothing', async ({ page }) => {
  // (guard above fails this on anything the page throws; what is asked for here is done with the keyboard still in
  // the box, as a tap on some screens and the app's own doing leave it)
  await start(page);
  await addFeature(page, { type: 'marker', at: { x: 520, y: 420 } }); // an object of the same layer, which has to go and come back with it
  const layer = () => page.evaluate(() => MB.state.activeLayerId);
  let y = 200;
  const write = async words => {
    await tool(page, 'text');
    await page.locator('#map').click({ position: { x: 320, y: y += 60 } }); // (a place of its own: a click on a text is that text's)
    await expect(page.locator('#map textarea:focus')).toHaveCount(1);
    if (words) await page.keyboard.type(words);
  };

  // a box still empty: it goes without a trace, and the rest of the layer is hidden with it
  await write('');
  await page.evaluate(id => { MB.setLayerVisible(id, false); MB.commit('layer visibility'); }, await layer());
  expect(await onMap(page), 'nothing of the layer is left on the map').toBe(0);
  await expect(box(page)).toHaveCount(0);
  expect(await objects(page), 'the empty box is gone, the marker is only hidden').toBe(1);
  await page.evaluate(id => { MB.setLayerVisible(id, true); MB.commit('layer visibility'); }, await layer());
  expect(await onMap(page)).toBe(1);

  // words typed a moment ago: a step of their own, which undoing the hiding leaves alone
  await write('Hidden');
  await page.evaluate(id => { MB.setLayerVisible(id, false); MB.commit('layer visibility'); }, await layer());
  expect(await onMap(page)).toBe(0);
  await page.evaluate(() => MB.undo());
  expect(await texts(page)).toEqual(['Hidden']);
  await expect(box(page), 'and it is on the map again').toHaveValue('Hidden');

  // the same for the layer deleted
  await write('Deleted');
  await page.evaluate(id => { MB.removeLayer(id); MB.commit('delete layer'); }, await layer());
  expect(await objects(page)).toBe(0);
  await page.evaluate(() => MB.undo());
  expect((await texts(page)).sort(), 'both texts are back').toEqual(['Deleted', 'Hidden']);

  // and another project taking this one's place while a text is typed
  await write('Kept');
  const id = await page.evaluate(async () => {
    const own = MB.state.projectId;
    MB.state.projectName = 'Written on';
    await MB.projects.confirmReplace('Open the other project', 'open');
    MB.newProject();
    return own;
  });
  expect(await objects(page), 'the new project holds nothing of it').toBe(0);
  await page.evaluate(i => MB.projects.open(i), id);
  expect((await texts(page)).sort(), 'and the words were saved with the project').toEqual(['Deleted', 'Hidden', 'Kept']);
});

test('a right-click in the words being written opens the browser\'s menu, and on any other text the object\'s', async ({ page }) => {
  await start(page);
  await addFeature(page, { type: 'text', text: 'Copy me', at: { x: 400, y: 300 } });
  await tool(page, 'select');
  // what became of the browser's own menu: it opens unless somebody prevented the event
  await page.evaluate(() => {
    window.kept = [];
    window.addEventListener('contextmenu', e => setTimeout(() => window.kept.push(e.defaultPrevented)), true);
  });
  const kept = () => page.evaluate(() => window.kept);
  const menu = page.locator('.mb-ctx:not(.sub)').first();

  await box(page).click();
  await expect(box(page)).toBeFocused();
  await box(page).click({ button: 'right' });
  await expect.poll(kept, 'the browser\'s own menu is let through').toEqual([false]);
  await expect(menu, 'and the app opens none').toBeHidden();
  await expect(box(page), 'the caret is still in the words').toBeFocused();

  // picked from the list its box is open too, but nobody is writing in it: the object's own menu
  await page.locator('#map').click({ position: { x: 560, y: 420 } });
  await page.locator('#layerScroll .obj-item').first().click();
  await box(page).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect.poll(kept).toEqual([false, true]);
  await page.keyboard.press('Escape');
});

test('a window made narrower leaves the map where it was moved to, away from the text being written', async ({ page }) => {
  await start(page);
  await tool(page, 'text');
  await page.locator('#map').click({ position: { x: 320, y: 240 } });
  await page.keyboard.type('Far off');
  const settled = () => page.evaluate(() => new Promise(done => { let n = 6; const next = () => (n-- ? requestAnimationFrame(next) : done()); next(); }));
  const at = () => page.evaluate(() => { const v = MB.test.view(); return [v.lat, v.lng]; });
  const narrower = async by => {
    const s = page.viewportSize(), was = await page.evaluate(() => MB.test.size().x);
    await page.setViewportSize({ width: s.width - by, height: s.height });
    await page.waitForFunction(w => MB.test.size().x < w, was);
    await settled();
  };
  const near = await at();
  await narrower(80);
  expect(await at(), 'the text is in view, and nothing of it was lost').toEqual(near);
  await page.evaluate(() => { const c = MB.test.toLatLng(2900, 240); MB.test.setView(c.lat, c.lng, 14); });
  await settled();
  await expect(box(page), 'the keyboard is still in the text').toBeFocused();
  const there = await at();
  await narrower(80);
  expect(await at()).toEqual(there);
});
