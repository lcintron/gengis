// Text objects in a real browser: a text on a hidden layer keeps its words across a reload, placing a text and
// writing in it is one undo step, a box left empty leaves no trace, and a text the user empties is removed cleanly
// (never kept as an object off the map). (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');

// Anything the page throws is a failure of the test that was running: a blur handler that takes a layer off the map
// while Leaflet is removing it, say, shows up here and nowhere else.
let raised = [];
test.beforeEach(({ page }) => {
  raised = [];
  page.on('pageerror', e => raised.push(String(e && e.message ? e.message : e)));
});
test.afterEach(() => {
  expect(raised, 'the page raised nothing').toEqual([]);
});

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
const onMap = page => page.evaluate(() => Object.keys(MB.featureLayers).filter(id => MB.map.hasLayer(MB.featureLayers[id])).length);
const steps = page => page.evaluate(() => MB.history.undo.length);
// the texts of the project as the project store has it saved (not the live one)
const saved = page => page.evaluate(async () => {
  const rec = await MB.projects.get(MB.state.projectId);
  return ((rec && rec.data && rec.data.features) || []).filter(f => f.type === 'text').map(f => f.text);
});

// The Text tool, a click on the map, the words typed into the box Geoman focuses, then the Select tool (the click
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
  await page.waitForFunction(() => window.MB && MB.projects && MB.projects.ready && MB.projects.owns());
  await page.waitForFunction(() => Object.keys(MB.featureLayers).length === 1);
  expect(await texts(page), 'rebuilt with the layer hidden: the words are kept').toEqual(['Hello world']);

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
  await page.evaluate(() => { const f = MB.featureLayers[Object.keys(MB.featureLayers)[0]]; MB.selectFeature(f); f.pm.focus(); });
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

  await box(page).click(); // a click inside the box: the text goes back into edit mode, keyboard and all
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
    const c = MB.map.getCenter();
    MB.restoreFeature({ type: 'marker', latlng: [c.lat + 0.01, c.lng], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker');
  });


  // the text selected, then clicked into (the first click selects it: Geoman keeps the keyboard out of a box that
  // is not being edited yet), then Bold pressed in Properties - which takes the keyboard out of the box again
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
    const c = MB.map.getCenter();
    MB.restoreFeature({ type: 'marker', latlng: [c.lat, c.lng], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker 1');
    MB.restoreFeature({ type: 'marker', latlng: [c.lat + 0.01, c.lng + 0.01], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker 2');
    MB.selectFeature(MB.featureLayers[Object.keys(MB.featureLayers)[1]]);
  });
  await page.locator('#propName').click();
  await page.keyboard.type('Alpha'); // typed, with the field never left
  await page.locator('#undoBtn').click();
  expect(await objects(page), 'both markers are still there').toBe(2);
  expect(await page.evaluate(() => MB.serializeProject().features.length)).toBe(2);
  // leaving the field saved the rename as a step of its own, and the Undo took that step back - no more
  await expect(page.locator('#redoBtn')).toBeEnabled();
  await page.locator('#redoBtn').click();
  const names = await page.evaluate(() => Object.keys(MB.featureLayers).map(id => MB.featureLayers[id].mb.name));
  expect(names.filter(n => n === 'Alpha').length, 'the rename is whole, and redo puts it back').toBe(1);
  expect(await objects(page)).toBe(2);
});

test('choosing Text again before the pointer crosses the map leaves no cursor marker behind', async ({ page }) => {
  await start(page);
  await placeText(page, 'x'); // ends on the Select tool button, so the pointer never crossed the map again
  await page.locator('[data-tool="text"]').click(); // armed, with its cursor marker
  await page.mouse.move(400, 300); // onto the map: Geoman's pending re-arm lands here
  await page.mouse.move(420, 320);
  expect(await page.locator('#map .cursor-marker').count(), 'one cursor marker, not one left on the map for good').toBe(1);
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
