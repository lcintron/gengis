// Layers in a real browser: adding, renaming, duplicating and deleting them from the panel, the eye and the lock,
// what a click picks where objects overlap (within a layer and across layers), an object's own eye and zoom rule, and
// moving an object to another layer, and undo and redo leaving the user in the layer they put themselves in.
// (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, drag, tool, features, selected, addFeature, view } = require('./support/app');

guard(test);

const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const onMap = (page, id) => page.evaluate(i => MB.test.onMap(i), id);
const layerIds = page => page.evaluate(() => MB.state.layers.map(l => l.id));
const activeLayer = page => page.evaluate(() => MB.activeLayer().id);
// A layer's own row (its objects' rows carry the same buttons, one row below).
const row = (page, id) => page.locator(`#layerScroll .layer-node[data-id="${id}"] > .layer-item`);
const objRow = (page, id) => page.locator(`#layerScroll .obj-item[data-fid="${id}"]`);

async function pick(page, id) {
  await click(page, await hit(page, id));
}

const BOX = [{ x: 300, y: 250 }, { x: 440, y: 250 }, { x: 440, y: 360 }, { x: 300, y: 360 }];
const OVER = [{ x: 380, y: 300 }, { x: 520, y: 300 }, { x: 520, y: 420 }, { x: 380, y: 420 }];
const OVERLAP = { x: 410, y: 330 }; // inside both of them

test('layers are added, renamed, duplicated and deleted from the panel, and what is drawn goes to the active one', async ({ page }) => {
  await start(page);
  const first = await activeLayer(page);

  await page.locator('#addLayerBtn').click();
  await page.waitForFunction(() => MB.state.layers.length === 2);
  const second = await activeLayer(page);
  expect(second, 'the new layer is the one drawn on').not.toBe(first);

  // drawn with the tool, not placed from code: a new object belongs to the active layer
  await tool(page, 'marker');
  await click(page, { x: 400, y: 300 });
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect((await features(page))[0].layerId, 'what is drawn goes to the active layer').toBe(second);
  await tool(page, 'select');

  // renamed in its row
  await row(page, second).locator('.layer-name').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Routes');
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => MB.getLayer(id).name === 'Routes', second);

  // duplicated with its objects, from the row's menu
  await row(page, second).locator('[data-act="layer-menu"]').click();
  await page.locator('.mb-ctx:not(.sub) li', { hasText: 'Duplicate layer' }).click();
  await page.waitForFunction(() => MB.state.layers.length === 3);
  expect((await features(page)).length, 'the copy brought the objects along').toBe(2);
  expect(await page.evaluate(() => MB.state.layers.map(l => l.name))).toContain('Routes copy');

  // and deleted with them, once the question is answered
  const copy = await activeLayer(page);
  await row(page, copy).locator('[data-act="del"]').click();
  await page.locator('.mb-ask [data-yes]').click();
  await page.waitForFunction(() => MB.state.layers.length === 2);
  expect((await features(page)).length).toBe(1);
});

test('a hidden layer (or a hidden object) is off the map, and a click where one was picks nothing', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  const where = await hit(page, marker);
  const layer = await activeLayer(page);
  await tool(page, 'select');

  await row(page, layer).locator('[data-act="vis"]').click();
  await page.waitForFunction(i => !MB.test.onMap(i), marker);
  await click(page, where);
  expect(await selected(page), 'nothing to pick where the marker was').toBe(null);

  await row(page, layer).locator('[data-act="vis"]').click();
  await page.waitForFunction(i => MB.test.onMap(i), marker);
  await click(page, where);
  expect(await selected(page)).toMatchObject({ id: marker });

  // the object's own eye does the same for it alone
  await objRow(page, marker).locator('[data-act="vis"]').click();
  await page.waitForFunction(i => !MB.test.onMap(i), marker);
  await click(page, where);
  expect(await selected(page), 'an object hidden on a shown layer is no more pickable').toBe(null);
});

test('an object on a locked layer is picked and read, but not changed, moved or deleted', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }, { x: 480, y: 330 }] });
  const layer = await activeLayer(page);
  await row(page, layer).locator('[data-act="lock"]').click();
  await page.waitForFunction(id => MB.getLayer(id).locked, layer);

  await tool(page, 'select');
  await pick(page, line);
  expect(await selected(page), 'a locked layer still hands its objects to Properties').toMatchObject({ id: line });
  await expect(page.locator('#propsBody'), 'read only, and it says which lock it is').toHaveClass(/props-locked/);
  await expect(page.locator('#propsBody .lock-note')).toContainText('is locked');
  await expect(page.locator('#propsBody [data-k="color"]')).toBeDisabled();

  await page.locator('#map').press('Delete');
  await expect(page.locator('#mb-toast.show')).toContainText('locked');
  expect((await features(page)).length, 'nothing is deleted off a locked layer').toBe(1);

  // (the map pans under the drag instead, so the object's own points are what say it stayed put)
  const before = (await features(page))[0].latlngs;
  await tool(page, 'move');
  await drag(page, await hit(page, line), { x: 620, y: 430 });
  expect((await features(page))[0].latlngs).toEqual(before);
});

test('a click where two shapes overlap picks the one in front, within a layer and across layers', async ({ page }) => {
  await start(page);
  const lower = await addFeature(page, { type: 'polygon', points: BOX });
  const upper = await addFeature(page, { type: 'polygon', points: OVER });
  await tool(page, 'select');

  await click(page, OVERLAP);
  expect(await selected(page), 'the one drawn last is in front').toMatchObject({ id: upper });

  // the other one brought to the front from Properties
  await objRow(page, lower).click();
  await page.locator('#propsBody [data-act="front"]').click();
  await page.keyboard.press('Escape');
  await click(page, OVERLAP);
  expect(await selected(page)).toMatchObject({ id: lower });

  // the same once they are on layers of their own: the upper layer's object takes the click
  const top = await page.evaluate(i => { const l = MB.createLayer('Top'); MB.moveFeatureToLayer(i, l.id); return l.id; }, upper);
  await page.keyboard.press('Escape');
  await click(page, OVERLAP);
  expect(await selected(page), 'the object of the layer above').toMatchObject({ id: upper });

  // that layer moved down in the panel: the other object is in front now
  await row(page, top).locator('[data-act="down"]').click();
  await page.waitForFunction(id => MB.state.layers[0].id === id, top);
  await page.keyboard.press('Escape');
  await click(page, OVERLAP);
  expect(await selected(page)).toMatchObject({ id: lower });
});

test('an object with a zoom rule is off the map outside it, and shown again while it is selected', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  await tool(page, 'select');
  await pick(page, marker);

  // the rule is set in Properties: shown only above zoom 15
  await page.locator('#propZoomOn').check();
  await page.locator('#propZoomLevel').fill('15');
  await page.locator('#propZoomLevel').blur();
  await page.waitForFunction(i => {
    const z = (MB.serializeProject().features.find(f => f.id === i) || {}).zoom;
    return !!z && z.on && z.level === 15 && z.op === '>';
  }, marker);
  expect(await onMap(page, marker), 'the object being worked on stays shown').toBe(true);

  await page.keyboard.press('Escape'); // let it go: the rule decides from here
  expect(await onMap(page, marker), 'hidden at zoom 14').toBe(false);

  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 15.25); });
  await page.waitForFunction(() => MB.test.view().zoom === 15.25);
  expect(await onMap(page, marker), 'shown above 15').toBe(true);

  await page.evaluate(() => { const v = MB.test.view(); MB.test.setView(v.lat, v.lng, 14); });
  await page.waitForFunction(() => MB.test.view().zoom === 14);
  expect(await onMap(page, marker)).toBe(false);

  // picked from the object list: shown again, so the rule can be changed with the object in sight
  await objRow(page, marker).click();
  expect(await selected(page)).toMatchObject({ id: marker });
  expect(await onMap(page, marker), 'a selected object is shown whatever its rule says').toBe(true);
});

test('an object is moved to another layer, and a new project keeps the view', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  const first = await activeLayer(page);
  await page.evaluate(() => { MB.createLayer('Other'); MB.commit('add layer'); });
  const other = await activeLayer(page);

  // moved with the Layer selector in Properties
  await tool(page, 'select');
  await pick(page, marker);
  await page.locator('#propLayer').selectOption(other);
  await page.waitForFunction(i => MB.serializeProject().features[0].layerId === i, other);
  expect(await onMap(page, marker), 'still on the map, on its new layer').toBe(true);
  expect(await layerIds(page)).toContain(first);

  const before = await view(page);
  await page.evaluate(() => MB.newProject());
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  expect(await view(page), 'a new project opens where the map was').toEqual(before);
  expect((await layerIds(page)).length).toBe(1);
});

// And the other half of that: a step is compared with the one before it to see whether anything changed, and the
// layer the user is working in is no part of that comparison either. It used to be, so after an undo had left the
// user in their own layer the next click that changed nothing - the shape a marker already has - recorded a step and
// threw away what there was to redo.
test('a click that changes nothing after an undo leaves the redo where it was', async ({ page }) => {
  await start(page);
  const first = await activeLayer(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 360, y: 280 } });
  await tool(page, 'select');
  await pick(page, marker);
  const shape = page.locator('#propsBody [data-set="markerShape"] button[data-v="dot"]');
  await shape.click();
  await page.waitForFunction(i => MB.serializeProject().features.find(f => f.id === i).style.markerShape === 'dot', marker);

  await page.locator('#addLayerBtn').click();
  await page.waitForFunction(() => MB.state.layers.length === 2);
  await addFeature(page, { type: 'marker', at: { x: 440, y: 320 } });

  // the user goes back to the first layer and undoes the second marker
  await row(page, first).locator('.layer-name').click();
  await page.waitForFunction(i => MB.activeLayer().id === i, first);
  await page.locator('#undoBtn').click();
  await expect.poll(() => page.evaluate(() => MB.serializeProject().features.length),
    { message: 'the undo took the second marker back (and not a step that changed nothing)' }).toBe(1);
  const steps = await page.evaluate(() => MB.history.undo.length);
  await expect(page.locator('#redoBtn'), 'there is something to redo').toBeEnabled();

  // the shape it already has, clicked again: nothing changed, so nothing is recorded and the redo stands
  await pick(page, marker);
  await expect(shape, 'the marker already has that shape').toHaveClass(/active/);
  await shape.click();
  await expect(page.locator('#redoBtn'), 'a click that changes nothing leaves the redo alone').toBeEnabled();
  expect(await page.evaluate(() => MB.history.undo.length), 'and records no step').toBe(steps);
  await page.locator('#redoBtn').click();
  await expect.poll(() => page.evaluate(() => MB.serializeProject().features.length),
    { message: 'and the redo puts it back' }).toBe(2);
  expect(await activeLayer(page), 'the user is still in their own layer').toBe(first);
});

test('undo and redo leave the active layer where the user put it, and the panel marks it', async ({ page }) => {
  await start(page);
  const first = await activeLayer(page);
  await addFeature(page, { type: 'marker', at: { x: 360, y: 280 } });

  await page.locator('#addLayerBtn').click();
  await page.waitForFunction(() => MB.state.layers.length === 2);
  const second = await activeLayer(page);
  expect(second, 'the new layer is the one drawn in').not.toBe(first);
  await addFeature(page, { type: 'marker', at: { x: 440, y: 320 } });

  // the user goes back to the first layer: a click on its row
  await row(page, first).locator('.layer-name').click();
  await page.waitForFunction(i => MB.activeLayer().id === i, first);

  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 1);
  expect(await activeLayer(page), 'the undo took the object back, not the user out of the layer').toBe(first);
  await expect(page.locator('#layerScroll .layer-node.active'), 'and the panel marks the layer the user is in')
    .toHaveAttribute('data-id', first);

  await page.locator('#redoBtn').click();
  await page.waitForFunction(() => MB.serializeProject().features.length === 2);
  expect(await activeLayer(page), 'redo leaves the user there too').toBe(first);
  await expect(page.locator('#layerScroll .layer-node.active')).toHaveAttribute('data-id', first);

  // back past the step that added the layer: the second layer is gone, and the first is where the user stays
  await page.locator('#undoBtn').click();
  await page.locator('#undoBtn').click();
  await page.waitForFunction(() => MB.state.layers.length === 1);
  expect(await activeLayer(page)).toBe(first);
  await expect(page.locator('#layerScroll .layer-node.active')).toHaveAttribute('data-id', first);
});
