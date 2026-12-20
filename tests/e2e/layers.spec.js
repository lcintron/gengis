// Layers in a real browser: adding, renaming, duplicating and deleting them from the panel, the eye and the lock,
// what a click picks where objects overlap (within a layer and across layers), an object's own eye and zoom rule, and
// moving an object to another layer. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, drag, tool, features, selected, addFeature } = require('./support/app');

guard(test);

const hit = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);
const onMap = (page, id) => page.evaluate(i => MB.test.onMap(i), id);
const layerIds = page => page.evaluate(() => MB.state.layers.map(l => l.id));
const activeLayer = page => page.evaluate(() => MB.activeLayer().id);
// A layer's own row (its objects' rows carry the same buttons, one row below).
const row = (page, id) => page.locator(`#layerScroll .layer-node[data-id="${id}"] > .layer-item`);

async function pick(page, id) {
  await click(page, await hit(page, id));
}

const BOX = [{ x: 300, y: 250 }, { x: 440, y: 250 }, { x: 440, y: 360 }, { x: 300, y: 360 }];
const OVER = [{ x: 380, y: 300 }, { x: 520, y: 300 }, { x: 520, y: 420 }, { x: 380, y: 420 }];
const OVERLAP = { x: 410, y: 330 }; // inside both of them

test('layers are added, renamed, duplicated and deleted from the panel, and new objects go to the active one', async ({ page }) => {
  await start(page);
  const first = await activeLayer(page);

  await page.locator('#addLayerBtn').click();
  await page.waitForFunction(() => MB.state.layers.length === 2);
  const second = await activeLayer(page);
  expect(second, 'the new layer is the one drawn on').not.toBe(first);

  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  expect((await features(page))[0].layerId, 'what is added goes to the active layer').toBe(second);
  expect(marker).toBeTruthy();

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
  await page.locator(`#layerScroll .obj-item[data-fid="${marker}"] [data-act="vis"]`).click();
  await page.waitForFunction(i => !MB.test.onMap(i), marker);
  await click(page, where);
  expect(await selected(page), 'an object hidden on a shown layer is no more pickable').toBe(null);
});

test('an object on a locked layer is picked but not moved', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }, { x: 480, y: 330 }] });
  const layer = await activeLayer(page);
  await row(page, layer).locator('[data-act="lock"]').click();
  await page.waitForFunction(id => MB.getLayer(id).locked, layer);

  await tool(page, 'select');
  await pick(page, line);
  expect(await selected(page), 'a locked layer still hands its objects to Properties').toMatchObject({ id: line });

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

  await page.evaluate(i => MB.featureToEdge(i, true), lower); // brought to the front
  await click(page, OVERLAP);
  expect(await selected(page)).toMatchObject({ id: lower });

  // the same once they are on layers of their own: the upper layer's object takes the click
  const top = await page.evaluate(i => { const l = MB.createLayer('Top'); MB.moveFeatureToLayer(i, l.id); return l.id; }, upper);
  await page.evaluate(() => MB.deselect());
  await click(page, OVERLAP);
  expect(await selected(page), 'the object of the layer above').toMatchObject({ id: upper });

  await page.evaluate(id => { MB.moveLayer(id, -1); MB.commit('reorder layers'); }, top);
  await page.evaluate(() => MB.deselect());
  await click(page, OVERLAP);
  expect(await selected(page), 'that layer moved down: the other object is in front now').toMatchObject({ id: lower });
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
  await page.waitForFunction(i => { const z = MB.featureLayers[i].mb.zoom; return z && z.on && z.level === 15 && z.op === '>'; }, marker);
  expect(await onMap(page, marker), 'the object being worked on stays shown').toBe(true);

  await page.keyboard.press('Escape'); // let it go: the rule decides from here
  expect(await onMap(page, marker), 'hidden at zoom 14').toBe(false);

  await page.evaluate(() => MB.map.setView(MB.map.getCenter(), 15.25, { animate: false }));
  await page.waitForFunction(() => MB.map.getZoom() === 15.25);
  expect(await onMap(page, marker), 'shown above 15').toBe(true);

  await page.evaluate(() => MB.map.setView(MB.map.getCenter(), 14, { animate: false }));
  await page.waitForFunction(() => MB.map.getZoom() === 14);
  expect(await onMap(page, marker)).toBe(false);

  // picked from the object list: shown again, so the rule can be changed with the object in sight
  await page.locator(`#layerScroll .obj-item[data-fid="${marker}"]`).click();
  expect(await selected(page)).toMatchObject({ id: marker });
  expect(await onMap(page, marker), 'a selected object is shown whatever its rule says').toBe(true);
});

test('an object is moved to another layer, and a new project keeps the view', async ({ page }) => {
  await start(page);
  const marker = await addFeature(page, { type: 'marker', at: { x: 400, y: 300 } });
  const first = await activeLayer(page);

  const other = await page.evaluate(() => MB.createLayer('Other').id);
  await page.evaluate(([i, l]) => MB.moveFeatureToLayer(i, l), [marker, other]);
  expect((await features(page))[0].layerId).toBe(other);
  expect(await onMap(page, marker), 'still on the map, on its new layer').toBe(true);
  expect(await layerIds(page)).toContain(first);

  const view = await page.evaluate(() => ({ lat: MB.map.getCenter().lat, lng: MB.map.getCenter().lng, zoom: MB.map.getZoom() }));
  await page.evaluate(() => MB.newProject());
  await page.waitForFunction(() => MB.serializeProject().features.length === 0);
  expect(await page.evaluate(() => ({ lat: MB.map.getCenter().lat, lng: MB.map.getCenter().lng, zoom: MB.map.getZoom() })), 'a new project opens where the map was').toEqual(view);
  expect((await layerIds(page)).length).toBe(1);
});
