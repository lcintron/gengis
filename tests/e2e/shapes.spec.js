// What the map draws of a project: lines, shapes, rectangles, circles and pictures on the ground, in the order the
// project puts them in, and what a click on one of them picks.
//
// These are the things an editor is about to be built on, and nothing else in this suite can reach them yet: the
// drawing tools make the objects of edit.spec.js and draw.spec.js, and until they are back the objects here are
// placed from the project itself (addFeature, which is the app's own restore). Every question is put to the map
// through MB.test, so no case here names the map library.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, click, tool, features, selected, steps, addFeature, still } = require('./support/app');

guard(test);

// Which object a click at this point would pick (null: none). The map answers, so this is what a click really meets.
const pickAt = (page, p) => page.evaluate(q => MB.test.pickAt(q.x, q.y), p);
// Where a click picks the object.
const hitPoint = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);

// A line, a filled shape, a rectangle and a circle, laid out so that none covers another.
async function drawing(page) {
  const line = await addFeature(page, { type: 'line', name: 'Route', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }] });
  const area = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 300, y: 320 }, { x: 420, y: 320 }, { x: 420, y: 400 }, { x: 300, y: 400 }] });
  const box = await addFeature(page, { type: 'rectangle', name: 'Plot', points: [{ x: 500, y: 250 }, { x: 600, y: 250 }, { x: 600, y: 320 }, { x: 500, y: 320 }] });
  const ring = await page.evaluate(() => {
    const ll = MB.test.toLatLng(560, 420);
    const f = MB.restoreFeature({ type: 'circle', name: 'Ring', style: MB.deepClone(MB.currentStyle), latlng: [ll.lat, ll.lng], radius: 400 });
    MB.commit('add circle');
    return f.mb.id;
  });
  await still(page);
  return { line, area, box, ring };
}

test('a project\'s lines, shapes, rectangles and circles are drawn where they belong', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  for (const [what, id] of Object.entries(ids)) {
    expect(await page.evaluate(i => MB.test.onMap(i), id), `${what} is on the map`).toBe(true);
    const p = await hitPoint(page, id);
    expect(p, `${what} has a point a click would pick it at`).toBeTruthy();
    expect(await pickAt(page, p), `a click there picks ${what}`).toBe(id);
  }
  // and nothing is picked where nothing is drawn
  expect(await pickAt(page, { x: 700, y: 520 })).toBe(null);
});

test('a filled shape takes a click anywhere inside it; an unfilled one only on its outline', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  const inside = { x: 360, y: 360 };
  expect(await pickAt(page, inside), 'inside the filled shape').toBe(ids.area);

  await click(page, await hitPoint(page, ids.area));
  await page.locator('#propsBody [data-k="fill"]').uncheck();
  await still(page);
  await page.keyboard.press('Escape');
  expect(await pickAt(page, inside), 'inside it once the fill is off').toBe(null);
  expect(await pickAt(page, await hitPoint(page, ids.area)), 'but its outline still picks it').toBe(ids.area);
});

test('a click picks the object and draws its glow; Escape and a click on the map let it go', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  await click(page, await hitPoint(page, ids.area));
  expect((await selected(page)).id, 'the one that was clicked').toBe(ids.area);
  expect(await page.evaluate(() => MB.test.highlighted()), 'its glow is drawn').toEqual([ids.area]);

  await page.keyboard.press('Escape');
  expect(await selected(page), 'nothing selected').toBe(null);
  expect(await page.evaluate(() => MB.test.highlighted()), 'and nothing glowing').toEqual([]);
});

test('a style change from Properties shows on the map at once', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  await click(page, await hitPoint(page, ids.line));
  expect((await selected(page)).id).toBe(ids.line);

  await page.locator('#propsBody [data-k="color"]').evaluate(el => { el.value = '#00ff88'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.locator('#propsBody [data-k="weight"]').fill('14');
  await page.locator('#propsBody [data-k="weight"]').dispatchEvent('input');
  await still(page);
  const drawn = await page.evaluate(id => MB.test.paintOf(id), ids.line);
  expect(drawn.color, 'the map draws it in the new color').toBe('#00ff88');
  expect(drawn.weight, 'at the new width').toBe(14);
  // a wider stroke is hit from further away: that is the same number the map drew with
  const p = await hitPoint(page, ids.line);
  expect(await pickAt(page, { x: p.x, y: p.y + 6 }), 'six pixels off a fourteen-wide line').toBe(ids.line);
  expect(await pickAt(page, { x: p.x, y: p.y + 30 }), 'thirty pixels off it').toBe(null);
});

test('an object deleted stops being drawn, and undo and redo put it back and take it away', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  const at = await hitPoint(page, ids.box);
  await click(page, at);
  expect((await selected(page)).id).toBe(ids.box);

  const before = await steps(page);
  await page.keyboard.press('Delete');
  await still(page);
  expect(await pickAt(page, at), 'nothing is drawn there any more').toBe(null);
  expect((await features(page)).find(f => f.id === ids.box)).toBeUndefined();
  expect(await steps(page), 'one step').toBe(before + 1);

  await page.evaluate(() => MB.undo());
  await still(page);
  expect(await pickAt(page, at), 'the undo draws it again').toBe(ids.box);
  await page.evaluate(() => MB.redo());
  await still(page);
  expect(await pickAt(page, at), 'and the redo takes it away again').toBe(null);
});

test('hiding an object, its layer, or locking it decides what a click can reach', async ({ page }) => {
  await start(page);
  const ids = await drawing(page);
  const at = await hitPoint(page, ids.area);

  await page.evaluate(id => MB.setFeatureVisible(id, false), ids.area);
  await still(page);
  expect(await pickAt(page, at), 'a hidden object is not drawn').toBe(null);
  await page.evaluate(id => MB.setFeatureVisible(id, true), ids.area);
  await still(page);
  expect(await pickAt(page, at), 'shown again').toBe(ids.area);

  const layer = await page.evaluate(() => MB.state.layers[0].id);
  await page.evaluate(id => MB.setLayerVisible(id, false), layer);
  await still(page);
  expect(await pickAt(page, at), 'a hidden layer takes its objects with it').toBe(null);
  await page.evaluate(id => MB.setLayerVisible(id, true), layer);
  await still(page);
  expect(await pickAt(page, at), 'and brings them back').toBe(ids.area);

  // locked: still picked and read, never changed (js/features.js decides that; the map still draws it)
  await page.evaluate(id => MB.setLayerLocked(id, true), layer);
  await click(page, at);
  expect((await selected(page)).id, 'a locked object is still picked').toBe(ids.area);
});

test('two shapes over one another are drawn and picked in the order the project puts them in', async ({ page }) => {
  await start(page);
  const under = await addFeature(page, { type: 'polygon', name: 'Under', points: [{ x: 300, y: 250 }, { x: 460, y: 250 }, { x: 460, y: 400 }, { x: 300, y: 400 }] });
  const over = await addFeature(page, { type: 'polygon', name: 'Over', points: [{ x: 340, y: 280 }, { x: 500, y: 280 }, { x: 500, y: 430 }, { x: 340, y: 430 }] });
  await still(page);
  const both = { x: 400, y: 340 }; // where the two overlap
  expect(await pickAt(page, both), 'the later one is on top').toBe(over);

  await page.evaluate(id => MB.featureToEdge(id, false), over);
  await still(page);
  expect(await pickAt(page, both), 'sent to the back, the other one is').toBe(under);
  await page.evaluate(id => MB.featureToEdge(id, true), over);
  await still(page);
  expect(await pickAt(page, both), 'and brought to the front again').toBe(over);
});

test('a picture on the ground is drawn between its corners, turned, and picked over the picture', async ({ page }) => {
  await start(page);
  const id = await page.evaluate(() => {
    const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    MB.state.svgLibrary['img-x'] = { name: 'Plan.png', kind: 'raster', aspect: 3, dataUrl: px };
    const ll = MB.test.toLatLng(450, 330);
    const f = MB.restoreFeature({ type: 'svg', name: 'Plan', style: MB.deepClone(MB.currentStyle),
      latlng: [ll.lat, ll.lng], svg: { svgId: 'img-x', mode: 'ground', rotation: 0, opacity: 1, width: 600 } });
    MB.commit('add picture');
    return f.mb.id;
  });
  await still(page);
  expect(await page.evaluate(i => MB.test.onMap(i), id)).toBe(true);
  expect(await pickAt(page, { x: 450, y: 330 }), 'over the middle of it').toBe(id);

  // three times as wide as it is tall: a point above its middle is past its top edge, and a quarter turn brings
  // that point onto it
  const above = await page.evaluate(i => { const c = MB.test.center(i); return { x: c.x, y: c.y - 25 }; }, id);
  expect(await pickAt(page, above), 'above a wide, short picture').toBe(null);
  // turned from Properties, as a user turns one
  await click(page, { x: 450, y: 330 });
  await page.locator('#propsBody [data-k="rotation"]').fill('90');
  await page.locator('#propsBody [data-k="rotation"]').dispatchEvent('input');
  await still(page);
  await page.keyboard.press('Escape');
  expect(await pickAt(page, above), 'turned a quarter: now over it').toBe(id);
});

test('the grid is drawn on the map, under the objects of the project', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.grids.setSystem('latlon'));
  await still(page);
  expect(await page.evaluate(() => MB.test.gridLines()), 'the lat/long grid is drawn').toBeGreaterThan(2);
  await page.evaluate(() => MB.grids.setSystem('none'));
  await still(page);
  expect(await page.evaluate(() => MB.test.gridLines()), 'and switched off again').toBe(0);
});

test('the pointer shows a hand over an object and nothing over bare map', async ({ page }) => {
  await start(page);
  await tool(page, 'select');
  const ids = await drawing(page);
  const over = async p => {
    const box = await page.locator('#map').boundingBox();
    await page.mouse.move(box.x + p.x, box.y + p.y);
    return page.evaluate(() => document.getElementById('map').classList.contains('mb-over-object'));
  };
  expect(await over(await hitPoint(page, ids.area)), 'over the shape').toBe(true);
  expect(await over({ x: 700, y: 520 }), 'over bare map').toBe(false);
});

test('the base map switched after a project is open goes under what is drawn, not over it', async ({ page }) => {
  await start(page, { tiles: true });
  const ids = await drawing(page);
  expect(await page.evaluate(() => MB.test.baseMapUnderneath()), 'before anything is switched').toBe(true);

  // a base map is chosen long after the project was drawn, which is when it used to land on top of everything
  await page.evaluate(() => MB.setBasemap('osm'));
  await still(page);
  expect(await page.evaluate(() => MB.test.baseMapUnderneath()), 'the new base map is underneath the drawing').toBe(true);
  expect(await pickAt(page, await hitPoint(page, ids.area)), 'and the shapes are still there to click').toBe(ids.area);

  // and an object added after the switch is over it too
  const late = await addFeature(page, { type: 'polygon', name: 'Late', points: [{ x: 620, y: 420 }, { x: 680, y: 420 }, { x: 680, y: 470 }] });
  await still(page);
  expect(await page.evaluate(() => MB.test.baseMapUnderneath())).toBe(true);
  expect(await pickAt(page, { x: 650, y: 440 })).toBe(late);
});

test('a line of one dash over a line of another is drawn over it, whatever order the dashes first appeared in', async ({ page }) => {
  await start(page);
  // five lines over one another: dashed, solid, solid, long-dash, solid. The last solid one is above the long-dash
  // one in the project, so it cannot share the long-dash one's set of layers.
  const base = await page.evaluate(() => MB.deepClone(MB.currentStyle));
  const dashes = ['dashed', 'solid', 'solid', 'longdash', 'solid'];
  const made = [];
  for (const dash of dashes) {
    made.push(await addFeature(page, { type: 'line', name: dash, style: Object.assign({}, base, { dash }),
      points: [{ x: 320, y: 300 }, { x: 560, y: 300 }] }));
  }
  await still(page);
  const runs = await Promise.all(made.map(id => page.evaluate(i => MB.test.drawRun(i), id)));
  expect(runs[3], 'the long-dashed line and the solid one above it are kept apart').not.toBe(runs[4]);
  expect(runs[4], 'and the one above is in the later run, so it draws over').toBeGreaterThan(runs[3]);

  // a patterned shape under a plain-filled one: the plain fill must not land under the pattern
  const under = await addFeature(page, { type: 'polygon', name: 'Hatched', style: Object.assign({}, base, { fill: true, fillPattern: 'hachure' }),
    points: [{ x: 320, y: 360 }, { x: 460, y: 360 }, { x: 460, y: 440 }] });
  const over = await addFeature(page, { type: 'polygon', name: 'Plain', style: Object.assign({}, base, { fill: true, fillPattern: 'solid' }),
    points: [{ x: 340, y: 380 }, { x: 480, y: 380 }, { x: 480, y: 460 }] });
  await still(page);
  const a = await page.evaluate(i => MB.test.drawRun(i), under);
  const b = await page.evaluate(i => MB.test.drawRun(i), over);
  expect(b, 'the plain fill is in a later run than the hatched shape it covers').toBeGreaterThan(a);
});

test('an object across the antimeridian is clicked where the map draws it', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(0, 179.99, 14));
  await still(page);
  // its longitude puts it a whole world to the west of the view; the copy of the world the map draws puts it on
  // screen a little to the right of the middle
  const id = await page.evaluate(() => {
    const f = MB.restoreFeature({ type: 'line', name: 'Across', style: MB.deepClone(MB.currentStyle),
      latlngs: [[0, -179.988], [0, -179.976]] });
    MB.commit('add line');
    return f.mb.id;
  });
  await still(page);
  expect(await page.evaluate(i => MB.test.onMap(i), id)).toBe(true);
  const world = await page.evaluate(() => 256 * Math.pow(2, MB.test.view().zoom));
  const off = await page.evaluate(i => MB.test.vertices(i)[0], id);
  const seen = { x: off.x + world, y: off.y };
  expect(seen.x, 'the copy that is drawn is on screen').toBeGreaterThan(0);
  expect(seen.x).toBeLessThan(1280);
  expect(await pickAt(page, seen), 'and a click there picks the line').toBe(id);
  await click(page, seen);
  expect((await selected(page)).id, 'a real click selects it too').toBe(id);
});

// A picture on the ground belongs to the object that holds it, not to the place in the pane that object happens to
// have. An undo builds every object of the project again, so after one the picture at a place is a new object.
const pictureOf = (page, id) => page.evaluate(i => MB.test.pictureOf(i), id);

async function groundPicture(page, name, at, width, opacity) {
  return page.evaluate(([n, p, w, o]) => {
    const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    MB.state.svgLibrary['img-' + n] = { name: n + '.png', kind: 'raster', aspect: 1, dataUrl: px };
    const ll = MB.test.toLatLng(p.x, p.y);
    const f = MB.restoreFeature({ type: 'svg', name: n, style: MB.deepClone(MB.currentStyle), latlng: [ll.lat, ll.lng],
      svg: { svgId: 'img-' + n, mode: 'ground', rotation: 0, opacity: o == null ? 1 : o, width: w } });
    MB.commit('add picture');
    return f.mb.id;
  }, [name, at, width, opacity]);
}

test('a picture on the ground that an undo built again is drawn as the object it now is', async ({ page }) => {
  await start(page);
  const id = await groundPicture(page, 'plan', { x: 450, y: 320 }, 600);
  await still(page);
  const was = await pictureOf(page, id);
  expect(was, 'it is drawn').toBeTruthy();

  // its opacity is changed, and the change undone: undo rebuilds every object of the project
  await click(page, { x: 450, y: 320 });
  await page.locator('#propsBody [data-k="opacity"]').fill('0.4');
  await page.locator('#propsBody [data-k="opacity"]').dispatchEvent('input');
  await still(page);
  await page.evaluate(() => MB.undo());
  await still(page);

  const now = await pictureOf(page, id);
  expect(now, 'the object that is there now is drawn').toBeTruthy();
  expect(now.source, 'from a source of its own').toBe(now.layer.replace(/-img$/, ''));
  // the same corners: a project writes a place with seven decimals, so they are compared to that
  now.coordinates.forEach((c, i) => c.forEach((v, j) => expect(v, 'at the place the object is').toBeCloseTo(was.coordinates[i][j], 6)));
  expect(now.opacity, 'with the opacity the undo put back').toBeCloseTo(was.opacity, 5);
  // and nothing of the object that went is left behind
  expect(await page.evaluate(() => MB.test.picturesDrawn()), 'one picture, drawn once').toBe(1);
});

test('two pictures on the ground reordered swap where they are drawn, and keep what they are', async ({ page }) => {
  await start(page);
  const a = await groundPicture(page, 'lower', { x: 420, y: 320 }, 500, 0.3);
  const b = await groundPicture(page, 'upper', { x: 470, y: 350 }, 500, 0.8);
  await still(page);

  const was = { a: await pictureOf(page, a), b: await pictureOf(page, b) };
  expect(was.a.opacity).toBeCloseTo(0.3, 5);
  expect(was.b.opacity).toBeCloseTo(0.8, 5);
  expect(was.a.at, 'b is drawn over a').toBeLessThan(was.b.at);

  await page.evaluate(i => MB.featureToEdge(i, true), a); // a to the front
  await still(page);
  const now = { a: await pictureOf(page, a), b: await pictureOf(page, b) };
  expect(now.a.opacity, 'each picture keeps its own opacity').toBeCloseTo(0.3, 5);
  expect(now.b.opacity).toBeCloseTo(0.8, 5);
  expect(now.a.source, 'and its own source').toBe(was.a.source);
  expect(now.b.source).toBe(was.b.source);
  expect(now.b.at, 'and now a is drawn over b').toBeLessThan(now.a.at);
});
