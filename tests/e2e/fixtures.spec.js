// Saved projects in a real browser: every fixture project (tests/fixtures/projects) must open and save back as the
// very same file, and an older file must come out as the file it has always come out as. A user's saved maps are
// the one thing the app must never lose, so the whole file is compared - objects, styles, labels, measurements,
// the base map, the definitions it carries and the display state - and what each object shows on the map is
// checked against what its layer, its own eye and its zoom rule say.
// (Run with: npm run e2e; GENGIS_UPDATE_FIXTURES=1 writes the saved files instead of comparing with them.)
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { guard, start, still } = require('./support/app');
const fixtures = require('../fixtures/projects');

guard(test);

// Writing the fixtures is something a person does once, reads, and commits; a build machine only ever checks them.
const UPDATE = !!process.env.GENGIS_UPDATE_FIXTURES && !process.env.CI;

test('the fixtures are never rewritten by a test run on a build machine', () => {
  expect(!!process.env.GENGIS_UPDATE_FIXTURES && !!process.env.CI,
    'GENGIS_UPDATE_FIXTURES is set with CI: a build machine checks the fixtures and never writes them').toBe(false);
});

// A fixture file is the saved project without the moment it was saved (which would differ on every run), and with
// the view rounded to where the map can really put it - six decimals of a degree, a tenth of a meter.
function forFile(p) {
  const out = JSON.parse(JSON.stringify(p));
  delete out.savedAt;
  if (out.view) { out.view.lat = +out.view.lat.toFixed(6); out.view.lng = +out.view.lng.toFixed(6); }
  return out;
}
// A comparison also leaves out which build saved it: a fixture is frozen at the build that generated it, and
// tests/parity.test.js is what records that.
function normalize(p) {
  const out = forFile(p);
  delete out.generator;
  return out;
}
const writeSaved = (name, p) => fs.writeFileSync(fixtures.savedPath(name), JSON.stringify(forFile(p), null, 2) + '\n');

// The project as the app would save it, once the map has settled where the project put it.
async function openAndSave(page, project) {
  await page.evaluate(p => MB.loadProject(p), project);
  await still(page);
  return page.evaluate(() => MB.serializeProject());
}

// Which objects are on the map, and which the project says should be.
const onMap = page => page.evaluate(() => {
  const out = {};
  MB.test.ids().forEach(id => { out[id] = MB.test.onMap(id); });
  return out;
});
function shouldShow(saved) {
  const zoom = saved.view ? saved.view.zoom : 0, out = {};
  for (const f of saved.features) {
    const layer = saved.layers.find(l => l.id === f.layerId);
    const z = f.zoom;
    const byZoom = !z || !z.on || z.level == null ? true : (z.op === '<' ? zoom < z.level : zoom > z.level);
    out[f.id] = !!layer && layer.visible !== false && f.visible !== false && byZoom;
  }
  return out;
}

// Every fixture: what the app saves for the hand-written source, what it saves after opening that file again, and
// what it saves after opening what it just saved. All three are the same file.
for (const name of fixtures.canonical) {
  test(`${name}: the project is saved, opened and saved back as the same file`, async ({ page }) => {
    await start(page);
    const fromSource = await openAndSave(page, fixtures.source(name));
    if (UPDATE) { writeSaved(name, fromSource); return; }

    const file = fixtures.saved(name);
    expect(normalize(fromSource), 'the hand-written project saves as its fixture file').toEqual(normalize(file));
    expect(await onMap(page), 'every object is shown exactly as its layer, its eye and its zoom rule say').toEqual(shouldShow(file));

    const reopened = await openAndSave(page, file);
    expect(normalize(reopened), 'the fixture file opens and saves back as itself').toEqual(normalize(file));
    expect(await onMap(page), 'and shows the same objects').toEqual(shouldShow(file));

    const again = await openAndSave(page, reopened);
    expect(normalize(again), 'and again, from what it just saved').toEqual(normalize(file));
  });
}

// A file that names no project of its own (every file before projects had ids) becomes a project of its own when
// it is opened, with an id that is new every time: the fixture holds this in its place, and the test only asks that
// a fresh one was made.
const NEW_ID = '(a new project id each time it is opened)';
function settleId(input, saved) {
  if (input.id) return saved;
  expect(saved.id, 'the project opened as a project of its own').toMatch(/^[0-9a-z]{8,}$/);
  saved.id = NEW_ID;
  return saved;
}

// An older file: what the app saves after opening it is pinned, so a migration cannot change quietly.
for (const name of fixtures.migrations) {
  test(`${name}: an older file opens as the project it has always opened as`, async ({ page }) => {
    await start(page);
    const input = fixtures.input(name);
    const saved = settleId(input, await openAndSave(page, input));
    if (UPDATE) { writeSaved(name, saved); return; }

    const file = fixtures.saved(name);
    expect(normalize(saved), 'the migrated project is the one that was pinned').toEqual(normalize(file));
    expect(await onMap(page), 'every object is shown exactly as its layer, its eye and its zoom rule say').toEqual(shouldShow(file));
    // and it is a project of today's schema: saved again, it stays itself
    expect(normalize(await openAndSave(page, saved)), 'and it saves back as itself').toEqual(normalize(file));
  });
}

test('a saved project carries no API key out of the device', async ({ page }) => {
  test.skip(UPDATE, 'the fixtures are being written, not checked');
  await start(page);
  // The schema 1 fixture's own definitions carry a key for its tile provider and for its data service.
  const input = fixtures.input('schema1');
  expect(JSON.stringify(input), 'the file this starts from does hold keys').toContain('secret-key');
  const saved = await openAndSave(page, input);
  expect(JSON.stringify(saved), 'what the app saves holds none').not.toContain('secret-key');

  // and the definitions the file carried were taken in, with their keys left behind: a key is the user's own and
  // never travels, so the recipient is asked for theirs (the fields must be read on definitions that are there)
  const kept = await page.evaluate(() => {
    const prov = MB.getProvider('old-prov');
    const data = (MB.settings.dataServices || []).find(d => d.id === 'old-data');
    return { prov: prov ? { name: prov.name, key: prov.key } : null, data: data ? { name: data.name, key: data.key } : null };
  });
  expect(kept.prov, 'the tile provider the file carried is on the device now').toMatchObject({ name: 'Old provider' });
  expect(kept.data, 'and so is its data service').toMatchObject({ name: 'Old service' });
  expect(kept.prov.key, 'the provider kept no key').toBeFalsy();
  expect(kept.data.key, 'the data service kept no key').toBeFalsy();
});

test('the view a project was left at comes back after a reload', async ({ page }) => {
  test.skip(UPDATE, 'the fixtures are being written, not checked');
  await start(page);
  // The empty project start() made is written out first. Without this wait the test would ride on that save,
  // which is still pending when the map moves below and would be written with whatever view it finds: the map
  // would never have had to save a move of its own, and the test would pass with nothing listening for one.
  // (owns() too: while a new project's lock is still being claimed nothing is written at all, and the "saved" the
  // project store is still showing is the one before it - js/projectstore.js, canWrite.)
  await page.waitForFunction(() => MB.projects.owns() && MB.projects.status === 'saved');

  await page.evaluate(() => MB.test.setView(41.5062, -72.5321, 11));
  await page.waitForFunction(() => MB.test.view().zoom === 11);
  // the save that moving the map asks for, written out now instead of on its own timer
  await page.evaluate(() => MB.projects.flush());

  await page.reload();
  await page.waitForFunction(() => window.MB && MB.test && MB.test.ready());
  const v = await page.evaluate(() => MB.test.view());
  expect(v.zoom, 'the zoom it was left at').toBe(11); // (not the 13 the app opens an empty map at)
  expect(Math.abs(v.lat - 41.5062) + Math.abs(v.lng + 72.5321), `and the place: ${v.lat}, ${v.lng}`).toBeLessThan(1e-6);
});

test('settings: the project opens with its own base map, units and overlays', async ({ page }) => {
  test.skip(UPDATE, 'the fixtures are being written, not checked');
  await start(page);
  await openAndSave(page, fixtures.saved('settings'));

  expect(await page.evaluate(() => MB.state.basemap), 'the base map the project carried is the one in use').toBe('custom:fx-prov');
  expect(await page.evaluate(() => MB.state.units)).toBe('nautical');
  expect(await page.evaluate(() => MB.state.coordFormat)).toBe('dms');
  expect(await page.evaluate(() => MB.state.gridLabels)).toBe('center');
  // the grid and its labels are drawn inside the map; the labels read what the project's own format asks for
  await expect.poll(() => page.evaluate(() => MB.test.overlayLabels('grid').length),
    { message: 'the lat/long grid is drawn, labels and all' }).toBeGreaterThan(0);
  expect((await page.evaluate(() => MB.test.overlayLabels('grid')))[0].text, 'in degrees, minutes and seconds').toMatch(/\d+°\d+′/);
  // the base map it names is not one of the app's own: it came with the project
  expect(await page.evaluate(() => (MB.getProvider('fx-prov') || {}).url)).toContain('tiles.example.com');
});

test('a base map the device does not know falls back to the default', async ({ page }) => {
  test.skip(UPDATE, 'the fixtures are being written, not checked');
  await start(page);
  const file = fixtures.saved('settings');
  // the same project without the definition that explains its base map
  const orphan = Object.assign(JSON.parse(JSON.stringify(file)), { tileProviders: [] });
  await openAndSave(page, orphan);
  expect(await page.evaluate(() => MB.state.basemap), 'the default base map, not a broken one').toBe('esriSat');
});

test('the turned rectangle keeps its corners, not its bounding box', async ({ page }) => {
  test.skip(UPDATE, 'the fixtures are being written, not checked');
  await start(page);
  await openAndSave(page, fixtures.saved('shapes'));
  const angle = await page.evaluate(() => MB.test.angle('rc-turned'));
  expect(Math.abs(angle - 30), `the rectangle lies at ${angle} degrees`).toBeLessThan(1);
  expect(await page.evaluate(() => MB.test.angle('rc-upright')), 'while the upright one lies square').toBe(0);
});
