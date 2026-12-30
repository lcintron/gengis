// Turning and tilting the map: the gestures that move the camera, and everything that must still land on the right
// piece of ground once it has moved.
//
// This is step 1 of the camera work - the facade and the gestures. The compass and tilt buttons, the keys that put
// the map back, the camera in a saved project, the grids and the angles of live craft come in the steps after it,
// and the cases for those are not here yet. Every question goes to the map through MB.test, so no case names the
// map library.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, at, click, dblclick, rightClick, drag, touchDrag, tool, addFeature, features, steps, still, view } = require('./support/app');

guard(test);

const camera = page => page.evaluate(() => MB.test.camera());
const setCamera = (page, bearing, pitch) => page.evaluate(c => MB.test.setCamera(c.bearing, c.pitch), { bearing, pitch });
const pickAt = (page, p) => page.evaluate(q => MB.test.pickAt(q.x, q.y), p);
const hitPoint = (page, id) => page.evaluate(i => MB.test.hitPoint(i), id);

// A drag with the right button held, which is the other way to turn the map.
async function rightDrag(page, from, to) {
  const a = await at(page, from), b = await at(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up({ button: 'right' });
}

test('Ctrl and drag turns and tilts the map; the same drag on its own pans it', async ({ page }) => {
  await start(page);
  const home = await view(page);
  await drag(page, { x: 480, y: 360 }, { x: 600, y: 260 }, { modifiers: ['Control'] });
  await still(page);
  const turned = await camera(page);
  expect(turned.bearing, 'dragged sideways with Ctrl: the map turned').not.toBe(0);
  expect(turned.pitch, 'and dragged upwards with Ctrl: it tilted').toBeGreaterThan(0);

  await setCamera(page, 0, 0);
  await still(page);
  await drag(page, { x: 480, y: 360 }, { x: 600, y: 260 });
  await still(page);
  expect(await camera(page), 'the same drag without Ctrl only pans').toEqual({ bearing: 0, pitch: 0 });
  const panned = await view(page);
  expect(Math.abs(panned.lat - home.lat) > 1e-6 || Math.abs(panned.lng - home.lng) > 1e-6).toBe(true);
});

// The engine's own rule goes around the middle of the screen, so a drag across the middle row turned the map first one
// way and then the other. The same movement of the hand turns it the same way everywhere, at the same speed.
for (const how of ['Ctrl', 'the right button']) {
  test(`a drag across the middle of the map turns it one way only, with ${how}`, async ({ page }) => {
    await start(page);
    // The bearing after every step of a drag, counted on past 180 so that a long turn is not read as a jump back.
    const turn = async (from, to) => {
      await setCamera(page, 0, 0);
      await still(page);
      const a = await at(page, from), b = await at(page, to), steps = 15, seen = [0];
      const button = how === 'Ctrl' ? 'left' : 'right';
      await page.mouse.move(a.x, a.y);
      if (how === 'Ctrl') await page.keyboard.down('Control');
      await page.mouse.down({ button });
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const now = (await camera(page)).bearing, was = seen[seen.length - 1];
        seen.push(now + 360 * Math.round((was - now) / 360));
      }
      await page.mouse.up({ button });
      if (how === 'Ctrl') await page.keyboard.up('Control');
      await still(page);
      return seen;
    };
    const across = [[{ x: 350, y: 200 }, { x: 650, y: 500 }], [{ x: 350, y: 500 }, { x: 650, y: 200 }],
      [{ x: 350, y: 200 }, { x: 650, y: 200 }], [{ x: 350, y: 500 }, { x: 650, y: 500 }]];
    for (const [from, to] of across) {
      const right = await turn(from, to), left = await turn(to, from);
      const say = `${JSON.stringify(from)} to ${JSON.stringify(to)}`;
      // each step is 20 px across, which is 6 degrees: none turns the map back, and none jumps
      for (let i = 1; i < right.length; i++) {
        expect(right[i] - right[i - 1], `${say}: step ${i} of ${right.map(Math.round)}`).toBeCloseTo(6, 0);
        expect(left[i] - left[i - 1], `${say}, back: step ${i} of ${left.map(Math.round)}`).toBeCloseTo(-6, 0);
      }
      expect(right[right.length - 1], `${say}: 300 px is a quarter turn`).toBeCloseTo(90, 0);
    }
  });
}

test('the right button turns the map, and the press that turned it opens no menu', async ({ page }) => {
  await start(page);
  await rightDrag(page, { x: 480, y: 360 }, { x: 620, y: 360 });
  await still(page);
  expect((await camera(page)).bearing, 'a right-drag sideways turns it').not.toBe(0);
  expect(await page.evaluate(() => MB.test.cameraDragged()), 'and the map knows the press moved the camera').toBe(true);
  await expect(page.locator('.mb-ctx'), 'no menu where the drag ended').toHaveCount(0);

  // a right-click that stands still is still a right-click
  await rightClick(page, { x: 480, y: 360 });
  await expect(page.locator('.mb-ctx'), 'the map\'s own menu').toHaveCount(1);
  expect(await page.evaluate(() => MB.test.cameraDragged()), 'nothing was dragged').toBe(false);
});

test('a right-click with an unsteady hand is still a right-click', async ({ page }) => {
  await start(page);
  // three pixels of hand movement: the map must not turn, and the menu must open
  const a = await at(page, { x: 480, y: 360 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(a.x + 3, a.y + 2, { steps: 3 });
  await page.mouse.up({ button: 'right' });
  await still(page);
  expect(await camera(page), 'the map did not move').toEqual({ bearing: 0, pitch: 0 });
  await expect(page.locator('.mb-ctx'), 'and the menu opened').toHaveCount(1);
  await page.keyboard.press('Escape');

  // and Ctrl and a click with the same unsteady hand selects rather than turning
  const shape = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  const p = await at(page, { x: 490, y: 350 });
  await page.keyboard.down('Control');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 3, p.y + 2, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Control');
  await still(page);
  expect(await camera(page), 'the camera is where it was').toEqual({ bearing: 0, pitch: 0 });
  expect(await page.evaluate(() => (MB.selected ? MB.selected.mb.id : null)), 'and the click picked the shape').toBe(shape);
});

test('a right-drag that starts on a pin turns the map and opens no menu either', async ({ page }) => {
  await start(page);
  const pin = await addFeature(page, { type: 'marker', name: 'Depot', at: { x: 480, y: 360 } });
  await still(page);
  const on = await hitPoint(page, pin);

  await rightDrag(page, on, { x: on.x + 140, y: on.y });
  await still(page);
  expect((await camera(page)).bearing, 'the map turned').not.toBe(0);
  await expect(page.locator('.mb-ctx'), 'and the pin opened no menu at the end of it').toHaveCount(0);

  // and a right-click that stands still on it, where the turn has put it, still opens its menu
  await rightClick(page, await hitPoint(page, pin));
  await expect(page.locator('.mb-ctx:not(.sub)'), 'the object\'s own menu').toContainText('Properties');
  await page.keyboard.press('Escape');
});

test('the map can be turned by the keyboard, and never rolled past level', async ({ page }) => {
  await start(page);
  await page.locator('#map').click({ position: { x: 480, y: 360 } });
  await page.keyboard.press('Shift+ArrowLeft');
  await still(page);
  const turned = await camera(page);
  expect(turned.bearing, 'Shift and an arrow turns it').not.toBe(0);
  expect(turned.pitch, 'and does not tilt it').toBe(0);
  await page.keyboard.press('Shift+ArrowUp');
  await still(page);
  expect((await camera(page)).pitch, 'Shift and up tilts it').toBeGreaterThan(0);
});

test('the map is never tilted past the horizon', async ({ page }) => {
  await start(page);
  await setCamera(page, 0, 85);
  await still(page);
  expect((await camera(page)).pitch, 'as far as the camera work allows, and no further').toBe(60);
  await setCamera(page, 0, -20);
  await still(page);
  expect((await camera(page)).pitch, 'and never below flat').toBe(0);
});

test('the bearing reaches the page, for everything drawn on the ground to turn back by', async ({ page }) => {
  await start(page);
  expect(await page.evaluate(() => MB.test.shownBearing()), 'north-up').toBe('0deg');
  await setCamera(page, 73, 0);
  await still(page);
  expect(await page.evaluate(() => MB.test.shownBearing())).toBe('73deg');
  // and the rule that uses it is in the page's own stylesheet
  const turned = await page.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'mb-ground-angle';
    document.getElementById('map').appendChild(el);
    const r = getComputedStyle(el).rotate;
    el.remove();
    return r;
  });
  expect(turned, 'something on the ground turns back by as much as the map turned').toBe('-73deg');
});

test('the grid keeps its figures at every bearing', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.grids.setSystem('latlon'));
  await still(page);
  const northUp = await page.evaluate(() => MB.test.gridLabels());
  expect(northUp.length, 'north-up the grid is labeled').toBeGreaterThan(2);
  expect(northUp.some(l => l.cls === 'v'), 'along the bottom').toBe(true);
  expect(northUp.some(l => l.cls === 'h'), 'and up the left').toBe(true);

  // turned a quarter of the way round, the meridians run across the screen and the parallels down it: a grid
  // labeled by the kind of line rather than by the rail it crosses loses every figure here
  await setCamera(page, 90, 0);
  await still(page);
  const turned = await page.evaluate(() => MB.test.gridLabels());
  expect(turned.length, 'turned 90 degrees it is still labeled').toBeGreaterThan(2);
  expect(turned.some(l => l.cls === 'v'), 'along the bottom').toBe(true);
  expect(turned.some(l => l.cls === 'h'), 'and up the left').toBe(true);

  await setCamera(page, 40, 45);
  await still(page);
  expect((await page.evaluate(() => MB.test.gridLabels())).length, 'turned and tilted too').toBeGreaterThan(2);
  await page.evaluate(() => MB.grids.setSystem('none'));
});

test('the figures along the bottom go up and down with what stands in the bottom corners', async ({ page }) => {
  await start(page);
  for (const system of ['latlon', 'mgrs']) {
    await page.evaluate(s => MB.grids.setSystem(s), system);
    const off = () => page.evaluate(() => { const y = MB.grids.spots().y, l = MB.test.gridLabels().filter(g => g.cls === 'v'); return l.length ? Math.round(Math.max(...l.map(g => Math.abs(g.at.y - y)))) : 'none'; });
    await expect.poll(off, 'as it starts').toBe(0);
    const was = await page.evaluate(() => MB.grids.spots().y);
    for (const px of ['60px', '']) { // (a readout or a credit that takes more lines, and fewer again)
      await page.evaluate(h => { document.querySelector('.mb-status').style.paddingBottom = h; }, px);
      expect(await page.evaluate(() => MB.grids.spots().y))[px ? 'toBeLessThan' : 'toBe'](px ? was - 20 : was);
      await expect.poll(off, system + ' ' + px).toBe(0);
    }
  }
  // what is loading comes and goes with every move: the figures neither hop with it nor stand under it
  const rail = busy => page.evaluate(b => { const el = document.querySelector('.mb-status .mb-busy'); el.classList.toggle('hidden', !b); const y = MB.grids.spots().y; return [y, document.querySelector('.mb-status').getBoundingClientRect().top - document.getElementById('map').getBoundingClientRect().top - y > 0]; }, busy);
  const quiet = await rail(false), loading = await rail(true);
  expect(Math.abs(quiet[0] - loading[0])).toBeLessThan(1.5);
  expect([quiet[1], loading[1]]).toEqual([true, true]);
  await page.evaluate(() => MB.grids.setSystem('none'));
});

test('north-up, the MGRS figures up the left are northings and nothing else', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.grids.setSystem('mgrs'));
  // Side by side across a zone, where the eastings lean: in some of these views one of them runs off the bottom left
  // corner of the map, over the northings' own edge.
  for (let lng = -97.3; lng < -96.35; lng += 0.05) {
    await page.evaluate(l => MB.test.setView(60, l, 10), lng);
    await still(page);
    const left = (await page.evaluate(() => MB.test.gridLabels())).filter(l => l.cls === 'h').sort((a, b) => b.at.y - a.at.y).map(l => +l.text);
    expect(left.length, 'the northings are named').toBeGreaterThan(2);
    left.slice(1).forEach((n, i) => expect((n - left[i] + 100) % 100, `at ${lng.toFixed(2)}, one step at a time going up: ${left}`).toBe(10));
  }
  await page.evaluate(() => MB.grids.setSystem('none'));
});

test('the MGRS grid names its zones at every bearing', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { MB.grids.setSystem('mgrs'); MB.test.setView(40, -100, 5); });
  await still(page);
  const zones = async () => (await page.evaluate(() => MB.test.overlayLabels('grid'))).filter(l => l.shown && l.classes.includes('mb-grid-gzd')).map(l => l.text);
  const northUp = await zones();
  expect(northUp, 'the zone in the middle of the map is named').toContain('14T');
  for (const [bearing, pitch] of [[45, 0], [90, 0], [180, 0], [-90, 0], [90, 40]]) {
    await setCamera(page, bearing, pitch);
    await still(page);
    const turned = await zones();
    expect(turned.length, `bearing ${bearing} pitch ${pitch}: about as many as north-up (${northUp.length})`).toBeGreaterThan(northUp.length / 2);
    expect(turned).toContain('14T');
  }
  await page.evaluate(() => MB.grids.setSystem('none'));
});

// Points all over the screen, edge to edge, as { x, y, lat, lng }.
const allOver = page => page.evaluate(() => {
  const s = MB.test.size(), out = [];
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) out.push(Object.assign({ x: s.x * i / 20, y: s.y * j / 20 }, MB.test.toLatLng(s.x * i / 20, s.y * j / 20)));
  return out;
});

test('what is loaded for a view holds everything on the screen, however it is turned and tilted', async ({ page }) => {
  await start(page);
  for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await setCamera(page, 0, 0);
    await still(page);
    const flat = await page.evaluate(() => MB.test.viewBox());
    expect(flat.load, 'flat and north-up it is the view and nothing more').toEqual(flat.view);
    const area = b => (b.north - b.south) * (b.east - b.west);
    for (const [bearing, pitch] of [[45, 0], [90, 0], [0, 45], [180, 50], [0, 60], [45, 60]]) {
      await setCamera(page, bearing, pitch);
      await still(page);
      const { load } = await page.evaluate(() => MB.test.viewBox());
      const out = (await allOver(page)).filter(p => p.lat > load.north + 1e-9 || p.lat < load.south - 1e-9 || p.lng > load.east + 1e-9 || p.lng < load.west - 1e-9);
      expect(out, `${size.width} px, bearing ${bearing} pitch ${pitch}: nothing on the screen is outside it`).toEqual([]);
      expect(area(load) / area(flat.load), 'and it is still so many screens of ground and not half a country').toBeLessThan(15);
    }
  }
});

test('a data layer asks for the ground on the screen, and what a steep tilt leaves out is the far edge', async ({ page }) => {
  await start(page);
  // the pieces asked for with a limit of 24, and which of the points on the screen are in none of them
  const asked = async (zoom, bearing, pitch) => {
    await page.evaluate(z => MB.test.setView(40, -100, z), zoom);
    await setCamera(page, bearing, pitch);
    await still(page);
    const cells = await page.evaluate(() => {
      const c = MB.data.cellsInView(2, 24);
      return c && { far: !!c.farCut, at: c.map(k => k.key.split('_').map(Number)) };
    });
    if (!cells) return null;
    const bare = (await allOver(page)).filter(p => !cells.at.some(([la, lo]) => p.lat >= la && p.lat <= la + 2 && p.lng >= lo && p.lng <= lo + 2));
    return { n: cells.at.length, far: cells.far, bare };
  };
  const flat = await asked(7, 0, 0);
  expect(flat.bare, 'flat and north-up, the whole screen').toEqual([]);
  expect(flat.n, 'which at this zoom is about what the limit allows').toBeLessThanOrEqual(24);
  for (const [bearing, pitch] of [[45, 0], [90, 0], [200, 0], [0, 45], [120, 45]]) {
    const c = await asked(7, bearing, pitch);
    expect(c, `bearing ${bearing} pitch ${pitch}: turning the map never takes the layer away`).not.toBeNull();
    expect(c.bare, `bearing ${bearing} pitch ${pitch}: and the whole screen has it`).toEqual([]);
    expect(c.far).toBe(false);
  }
  const steep = await asked(7, 30, 60);
  expect(steep.n, 'tilted as far as it goes, twice the limit and no more').toBe(48);
  expect(steep.far, 'and the panel can say so').toBe(true);
  const height = await page.evaluate(() => MB.test.size().y);
  steep.bare.forEach(p => expect(p.y, 'only the far edge is without it').toBeLessThan(height * 0.2));
  expect(await asked(5, 0, 0), 'a view too large flat').toBeNull();
  expect(await asked(5, 45, 45), 'is too large turned as well').toBeNull();
});

test('a click picks the object under the pointer on a turned and tilted map', async ({ page }) => {
  await start(page);
  const area = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  await setCamera(page, 73, 40);
  await still(page);
  const p = await hitPoint(page, area);
  expect(p, 'the map says where the shape is drawn now').toBeTruthy();
  expect(await pickAt(page, p), 'and a click there picks it').toBe(area);
  await click(page, p);
  expect(await page.evaluate(() => (MB.selected ? MB.selected.mb.id : null)), 'the click selects it').toBe(area);
});

test('the plane of the ground is the screen itself while the map is flat, at any bearing', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 0);
  await still(page);
  const flat = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(flat.plane.x - flat.screen.x), 'turned but flat: the same pixel').toBeLessThan(1);
  expect(Math.abs(flat.plane.y - flat.screen.y)).toBeLessThan(1);

  await setCamera(page, 73, 40);
  await still(page);
  const tilted = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(tilted.plane.y - tilted.screen.y), 'tilted: the screen moves and the plane does not').toBeGreaterThan(1);
  expect(Math.abs(tilted.plane.x - flat.plane.x), 'the plane is the same ground as before the tilt').toBeLessThan(2);
});

test('the whole edge of a circle catches on a tilted map', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'circle', at: { x: 480, y: 340 }, radius: 800 });
  for (const [bearing, pitch] of [[0, 30], [0, 55], [40, 55]]) {
    await setCamera(page, bearing, pitch);
    await still(page);
    const kinds = await page.evaluate(i => {
      const c = MB.serializeProject().features.find(f => f.id === i);
      return [0, 45, 90, 135, 180, 225, 270, 315].map(b => {
        const e = MB.destination({ lat: c.latlng[0], lng: c.latlng[1] }, b, 800), p = MB.test.enginePoint(e.lat, e.lng);
        const hit = MB.edit.snap.find([p.x, p.y]);
        return !!hit && hit.dist < 2;
      });
    }, id);
    expect(kinds, `bearing ${bearing}, tilt ${pitch}: all the way around`).toEqual(Array(8).fill(true));
  }
});

test('Ctrl and drag on an object turns the map and leaves the object where it is', async ({ page }) => {
  await start(page);
  const area = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 420, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 420, y: 400 }] });
  await still(page);
  const before = await page.evaluate(() => MB.serializeProject().features[0].latlngs);
  const was = await steps(page);
  await drag(page, { x: 490, y: 350 }, { x: 600, y: 350 }, { modifiers: ['Control'] });
  await still(page);
  expect((await camera(page)).bearing, 'the camera turned').not.toBe(0);
  expect(await page.evaluate(() => MB.serializeProject().features[0].latlngs), 'and the shape did not move').toEqual(before);
  expect(await steps(page), 'nothing was done to undo').toBe(was);
});

// A place inside the upright box around a turned view and yet off the screen: near that box's north-east corner, or
// its south-east one (tilted and north-up, the screen is narrow at its foot).
const boxCorner = (page, south) => page.evaluate(south => {
  const v = MB.test.viewBox().view;
  const ll = { lat: south ? v.south + (v.north - v.south) * 0.04 : v.north - (v.north - v.south) * 0.04, lng: v.east - (v.east - v.west) * 0.04 };
  const p = MB.test.toPoint(ll.lat, ll.lng), size = MB.test.size();
  return { ll, off: p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y };
}, !!south);
const onScreen = (page, ll) => page.evaluate(q => {
  const p = MB.test.toPoint(q.lat, q.lng), size = MB.test.size();
  return p.x >= 0 && p.y >= 0 && p.x <= size.x && p.y <= size.y;
}, ll);

test('an object chosen in the list is brought into view on a turned map', async ({ page }) => {
  await start(page);
  for (const [bearing, pitch] of [[45, 0], [30, 40]]) {
    await page.evaluate(() => MB.test.setView(40, -100, 14));
    await setCamera(page, bearing, pitch);
    await still(page);
    const corner = await boxCorner(page);
    expect(corner.off, 'the corner of the box is off the screen').toBe(true);
    const id = await page.evaluate(ll => {
      const f = MB.restoreFeature({ type: 'marker', name: 'Corner', latlng: [ll.lat, ll.lng], style: MB.deepClone(MB.currentStyle) });
      MB.commit('add marker');
      return f.mb.id;
    }, corner.ll);
    await page.locator(`#layerScroll .obj-item[data-fid="${id}"]`).click();
    await still(page);
    expect(await onScreen(page, corner.ll), `bearing ${bearing} pitch ${pitch}: the object is on the screen`).toBe(true);

    // one that is on the screen already moves nothing
    const was = await view(page);
    await page.locator(`#layerScroll .obj-item[data-fid="${id}"]`).click();
    await still(page);
    expect(await view(page), 'and chosen again, the map stays').toEqual(was);
  }
});

// A places search answered here in place of the service's: nine by nine cafes all over the box it is asked for, or
// only the ones given. Returns what the panel then says and lists.
async function searchPlaces(page, only) {
  await page.evaluate(async only => {
    MB.search.overpass = async q => {
      const [s, w, n, e] = /\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/.exec(q).slice(1).map(Number), at = only ? only.slice() : [];
      for (let i = 0; !only && i < 81; i++) at.push({ lat: s + (n - s) * (0.02 + 0.12 * (i % 9)), lng: w + (e - w) * (0.02 + 0.12 * Math.floor(i / 9)) });
      return { elements: at.map((p, i) => ({ type: 'node', id: i + 1, lat: p.lat, lon: p.lng, tags: { name: 'Cafe ' + i + ' @' + p.lat + ',' + p.lng } })) };
    };
    MB.ui.showTab('places');
    await MB.ui.runPoiSearch('amenity=cafe');
  }, only || null);
  await still(page);
  return page.evaluate(() => ({ status: document.querySelector('#poiStatus').textContent,
    found: Array.from(document.querySelectorAll('.poi-item .pname')).map(el => { const [lat, lng] = /@([-\d.]+),([-\d.]+)/.exec(el.textContent).slice(1).map(Number); return { lat, lng }; }) }));
}

test('a places search on a turned or tilted map lists what is on the screen, and leaves the map alone', async ({ page }) => {
  await start(page);
  for (const [bearing, pitch] of [[45, 0], [0, 60], [30, 40]]) {
    const what = `bearing ${bearing} pitch ${pitch}`;
    await page.evaluate(() => MB.test.setView(40, -100, 14));
    await setCamera(page, bearing, pitch);
    await still(page);
    const corner = await boxCorner(page, true);
    expect(corner.off, 'the corner of the box is off the screen').toBe(true);
    const was = await view(page);
    for (let i = 1; i <= 4; i++) {
      const { status, found } = await searchPlaces(page);
      expect(await view(page), `${what}: search ${i} moves nothing`).toEqual(was);
      expect(found.length, `${what}: some of the box is on the screen, and not all of it`).toBeGreaterThan(5);
      expect(found.length).toBeLessThan(81);
      const off = await page.evaluate(list => {
        const size = MB.test.size();
        return list.filter(ll => { const p = MB.test.toPoint(ll.lat, ll.lng); return p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y; });
      }, found);
      expect(off, `${what}: every one of them is on the screen`).toEqual([]);
      expect(status).toBe(found.length + ' results in view');
    }

    // nothing on the screen, something beside it: the map goes there
    const there = [corner.ll, { lat: corner.ll.lat - 0.0005, lng: corner.ll.lng - 0.0005 }];
    const beside = await searchPlaces(page, there);
    expect(beside.status).toBe('2 results in view');
    for (const ll of there) expect(await onScreen(page, ll), `${what}: what was found beside the screen is on it now`).toBe(true);
  }

  // north-up and flat every result is kept, and one outside the view is moved to
  await page.evaluate(() => MB.test.setView(40, -100, 14));
  await setCamera(page, 0, 0);
  await still(page);
  const was = await view(page);
  expect((await searchPlaces(page)).status).toBe('81 results in view');
  expect(await view(page), 'flat, the box is the view: nothing moves').toEqual(was);
  const outside = { lat: 40.2, lng: -100 };
  expect((await searchPlaces(page, [outside, { lat: 40, lng: -100 }])).status).toBe('2 results in view');
  expect(await onScreen(page, outside), 'flat, every result is brought into view').toBe(true);
});

test('undoing a change leaves the camera where the user put it', async ({ page }) => {
  await start(page);
  await addFeature(page, { type: 'line', name: 'Route', points: [{ x: 300, y: 250 }, { x: 420, y: 250 }] });
  await setCamera(page, 73, 40);
  await still(page);
  await page.evaluate(() => MB.undo());
  await still(page);
  expect(await camera(page), 'the view is not part of what undo puts back').toEqual({ bearing: 73, pitch: 40 });
});

test('a turned map still pans, zooms and comes back to north when it is put back', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 40);
  await still(page);
  const before = await view(page);
  await drag(page, { x: 480, y: 360 }, { x: 560, y: 300 });
  await still(page);
  const panned = await view(page);
  expect(Math.abs(panned.lat - before.lat) > 1e-6 || Math.abs(panned.lng - before.lng) > 1e-6, 'a plain drag still pans').toBe(true);
  expect(await camera(page), 'and leaves the camera as it was').toEqual({ bearing: 73, pitch: 40 });

  await setCamera(page, 0, 0);
  await still(page);
  expect(await camera(page), 'put back to north and flat').toEqual({ bearing: 0, pitch: 0 });
  const back = await page.evaluate(() => MB.test.planeAndScreen(520, 330));
  expect(Math.abs(back.plane.x - 520), 'and a pixel is that pixel again').toBeLessThan(1);
  expect(Math.abs(back.screen.y - 330)).toBeLessThan(1);
});

/* ---------- putting it back, and keeping it ---------- */

test('the compass is there only while the map is turned, and a click on it faces north', async ({ page }) => {
  await start(page);
  const compass = page.locator('.mb-compass-ctl');
  await expect(compass, 'north-up and flat, there is nothing to put back').toBeHidden();

  await setCamera(page, 73, 40);
  await still(page);
  await expect(compass, 'turned, it offers the way back').toBeVisible();
  await expect(compass.locator('a'), 'and says what it will do').toHaveAttribute('title', /Face north and flat/);
  // the needle is turned by the map's own bearing, the other way round
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.mb-compass-needle')).rotate)).toBe('-73deg');

  await compass.locator('a').click();
  await expect.poll(() => camera(page), { message: 'the map eases back to north and flat' }).toEqual({ bearing: 0, pitch: 0 });
  await expect(compass, 'and the compass goes with the turn it undid').toBeHidden();
});

test('Shift+N and the project menu put the map back to north and flat', async ({ page }) => {
  await start(page);
  await setCamera(page, 120, 50);
  await still(page);
  await page.locator('#map').click({ position: { x: 480, y: 360 } });
  await page.keyboard.press('Shift+N');
  await expect.poll(() => camera(page), { message: 'Shift+N' }).toEqual({ bearing: 0, pitch: 0 });

  await setCamera(page, -40, 20);
  await still(page);
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="north"]').click();
  await expect.poll(() => camera(page), { message: 'and the menu entry' }).toEqual({ bearing: 0, pitch: 0 });
});

test('a turned view is saved with the project and comes back with it; a flat one writes nothing', async ({ page }) => {
  await start(page);
  expect(await page.evaluate(() => MB.serializeProject().view), 'a flat north-up project says nothing of the camera')
    .toEqual({ lat: expect.any(Number), lng: expect.any(Number), zoom: 14 });

  await setCamera(page, 73.26, 40);
  await still(page);
  const saved = await page.evaluate(() => MB.serializeProject());
  expect(saved.view.bearing, 'turned, the camera comes with the view').toBeCloseTo(73.3, 1);
  expect(saved.view.pitch).toBeCloseTo(40, 1);

  // somewhere else entirely, and then the project opened again
  await setCamera(page, 0, 0);
  await page.evaluate(() => MB.test.setView(10, 20, 10));
  await still(page);
  await page.evaluate(p => MB.loadProject(p), saved);
  await still(page);
  expect(await camera(page), 'the map is looking the way it was saved').toEqual({ bearing: 73.3, pitch: 40 });
  expect((await view(page)).zoom).toBe(14);

  // and a project saved flat opens flat, however the map was turned before it
  const flat = await page.evaluate(() => { MB.test.setCamera(0, 0); return MB.serializeProject(); });
  await setCamera(page, 90, 30);
  await still(page);
  await page.evaluate(p => MB.loadProject(p), flat);
  await still(page);
  expect(await camera(page), 'a project with no camera in it is a flat north-up one').toEqual({ bearing: 0, pitch: 0 });
});

/* ---------- editing on a map that is turned and tilted ---------- */

// Moving, scaling and turning are all the same question: they are similarities of the ground, and in screen pixels
// they are one only while the map is flat. Tilted, a shape dragged across the screen used to have its far corners
// travel further over the ground than its near ones - it landed off the pointer and came out a different shape.
const ringOf = (page, id) => page.evaluate(i => MB.test.ring(i), id);
const sidesOf = (page, ring) => page.evaluate(r => MB.test.sides(r), ring);
const groundMoves = (page, was, now) => page.evaluate(([a, b]) => MB.test.moves(a, b), [was, now]);

async function aBoxOnTheGround(page) {
  const id = await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 330, y: 230 }, { x: 520, y: 230 }, { x: 520, y: 380 }, { x: 330, y: 380 }] });
  await still(page);
  return id;
}

test('a shape dragged on a turned and tilted map lands under the pointer, and is the same shape', async ({ page }) => {
  await start(page);
  const poly = await aBoxOnTheGround(page);
  await setCamera(page, 73, 40);
  await still(page);
  await tool(page, 'select');
  await click(page, await hitPoint(page, poly));
  await tool(page, 'move');
  await still(page);

  const was = await ringOf(page, poly);
  const wasSides = await sidesOf(page, was);
  const from = await page.evaluate(i => MB.test.center(i), poly);
  const pointerGround = await page.evaluate(f => MB.test.apart(MB.test.toLatLng(f.x, f.y), MB.test.toLatLng(f.x + 108, f.y)), from);
  await drag(page, from, { x: from.x + 108, y: from.y });
  await still(page);

  const now = await ringOf(page, poly);
  const moves = await groundMoves(page, was, now);
  for (const m of moves) expect(Math.abs(m - pointerGround), `every corner moved the ground the pointer moved (${Math.round(m)} against ${Math.round(pointerGround)})`).toBeLessThan(2);
  const sides = await sidesOf(page, now);
  sides.forEach((s, i) => expect(Math.abs(s - wasSides[i]), 'and the shape is the shape it was').toBeLessThan(2));
});

test('a shape scaled and turned on a tilted map keeps its proportions and its size on the ground', async ({ page }) => {
  await start(page);
  const poly = await aBoxOnTheGround(page);
  await setCamera(page, 73, 40);
  await still(page);
  await tool(page, 'select');
  await click(page, await hitPoint(page, poly));
  await tool(page, 'scale');
  await expect(page.locator('.mb-scale-box')).toBeVisible();

  // Shift: both ways by the same factor, so the ratio of two sides on the ground cannot change
  const was = await sidesOf(page, await ringOf(page, poly));
  const b = await page.locator('.mb-scale-h[data-h="se"]').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 70, b.y + b.height / 2 + 70, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await still(page);
  const grown = await sidesOf(page, await ringOf(page, poly));
  expect(grown[0], 'it grew').toBeGreaterThan(was[0] + 20);
  expect(Math.abs(grown[0] / grown[1] - was[0] / was[1]), 'and kept its proportions on the ground').toBeLessThan(0.02);

  // and a turn by the knob is a turn of the ground: every side as long as it was
  const before = await sidesOf(page, await ringOf(page, poly));
  const knob = await page.locator('.mb-rot-h').boundingBox();
  if (knob) {
    await page.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
    await page.mouse.down();
    await page.mouse.move(knob.x + knob.width / 2 + 90, knob.y + knob.height / 2 + 60, { steps: 10 });
    await page.mouse.up();
    await still(page);
    const after = await sidesOf(page, await ringOf(page, poly));
    after.forEach((s, i) => expect(Math.abs(s - before[i]), 'a turn changes no length on the ground').toBeLessThan(3));
  }
});

// One of the Scale tool's handles, dragged by (dx, dy). With `hold`, asked about before the button comes up.
async function dragScaleHandle(page, h, dx, dy, hold) {
  const b = await page.locator(`.mb-scale-h[data-h="${h}"]`).boundingBox();
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: Math.max(1, Math.round(Math.hypot(dx, dy) / 10)) });
  const asked = hold ? await hold() : null;
  await page.mouse.up();
  await still(page);
  return asked;
}
const scaleBox = page => page.evaluate(() => { const s = MB.scaler.box.style; return { w: parseFloat(s.width), h: parseFloat(s.height) }; });
async function pickForScaling(page, id) {
  await tool(page, 'select');
  await click(page, await hitPoint(page, id));
  await tool(page, 'scale');
  await expect(page.locator('.mb-scale-box')).toBeVisible();
}

test('the Scale box of a circle is as big as the circle on a turned map, and pulls it by its handles', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'circle', name: 'Range', radius: 800, at: { x: 480, y: 350 } });
  await pickForScaling(page, id);
  const flat = await scaleBox(page);
  for (const bearing of [45, 90, 180]) {
    await setCamera(page, bearing, 0);
    await still(page);
    const turned = await scaleBox(page);
    expect(Math.abs(turned.w - flat.w), `as wide at bearing ${bearing}`).toBeLessThan(1);
    expect(Math.abs(turned.h - flat.h), `and as tall at bearing ${bearing}`).toBeLessThan(1);
  }
  await setCamera(page, 90, 0);
  await still(page);
  await dragScaleHandle(page, 'se', 60, 60);
  const grown = (await features(page)).find(f => f.id === id).radius;
  const want = 800 * (flat.w + 60) / flat.w;
  expect(Math.abs(grown - want) / want, 'and it grew by what the handle was dragged').toBeLessThan(0.02);

  // a circle reaching past the 180th meridian is no wider for being there
  await setCamera(page, 0, 0);
  await page.evaluate(() => MB.test.setView(10, 179.99, 13));
  await still(page);
  const far = await page.evaluate(() => {
    const f = MB.restoreFeature({ type: 'circle', radius: 3000, latlng: [10, 179.99], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add circle');
    return f.mb.id;
  });
  await pickForScaling(page, far);
  expect((await scaleBox(page)).w, 'the box is the circle, not the whole world').toBeLessThan(400);
});

test('a selection reaching behind a tilted camera has every handle of its Scale box in reach, and scales as a whole', async ({ page }) => {
  await start(page);
  // a field from the middle of the screen to far below it, and by its near end a text, a range and a pin, as a group
  await addFeature(page, { type: 'polygon', name: 'Field', points: [{ x: 460, y: 330 }, { x: 700, y: 330 }, { x: 700, y: 2600 }, { x: 460, y: 2600 }] });
  await addFeature(page, { type: 'text', name: 'Note', text: 'Gate', at: { x: 580, y: 2500 } });
  await addFeature(page, { type: 'circle', name: 'Range', radius: 900, at: { x: 580, y: 2300 } });
  await addFeature(page, { type: 'marker', name: 'Pin', at: { x: 640, y: 380 } });
  const box = () => page.evaluate(() => { const s = MB.scaler.box.style, n = k => parseFloat(s[k]); return { x: n('left'), y: n('top'), w: n('width'), h: n('height'), shown: s.display !== 'none' }; });
  // which handles, and the knob, a press beside their middle would not take hold of (the knob's stem ends on the middle
  // of the top one)
  const outOfReach = () => page.evaluate(() => Array.from(document.querySelectorAll('.mb-scale-h, .mb-rot-h')).filter(h => {
    const r = h.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2 + 2, r.top + r.height / 2) !== h;
  }).map(h => h.dataset.h));
  // every place of the project, and the size of the circle, in pixels of a flat map at one zoom (the ground)
  const ground = () => page.evaluate(() => {
    const out = [], add = ([lat, lng]) => out.push({ x: lng, y: Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI });
    for (const f of MB.serializeProject().features) { if (f.latlng) add(f.latlng); else f.latlngs[0].forEach(add); }
    return { places: out, radius: MB.serializeProject().features.find(f => f.type === 'circle').radius };
  });

  // flat, the group's box reaches the text below the screen, whose element is hidden there
  await tool(page, 'scale');
  await page.evaluate(() => MB.selectGroup(MB.activeLayer().id));
  await still(page);
  const flat = await box();
  expect(Math.abs(flat.x - 460), 'flat, the box is around all of it').toBeLessThan(12);
  expect(Math.abs(flat.y - 330)).toBeLessThan(12);
  expect(Math.abs(flat.y + flat.h - 2600)).toBeLessThan(12);
  expect(flat.w).toBeLessThan(265);

  for (const [bearing, pitch] of [[0, 60], [20, 55]]) {
    await setCamera(page, bearing, pitch);
    await still(page);
    expect((await box()).shown, `bearing ${bearing} pitch ${pitch}: there is a box`).toBe(true);
    expect(await outOfReach(), `bearing ${bearing} pitch ${pitch}: every handle can be taken hold of`).toEqual([]);
  }

  // pulled by a corner, all of it grows by one and the same factor, what is behind the camera with the rest
  const was = await ground();
  await dragScaleHandle(page, 'se', 60, 0);
  const now = await ground(), apart = (g, i, j) => Math.hypot(g.places[i].x - g.places[j].x, g.places[i].y - g.places[j].y);
  const by = apart(now, 0, 1) / apart(was, 0, 1);
  expect(by, 'it grew').toBeGreaterThan(1.02);
  for (let i = 0; i < was.places.length; i++) {
    for (let j = 0; j < i; j++) expect(Math.abs(apart(now, i, j) / apart(was, i, j) / by - 1), `places ${j} and ${i} are as much farther apart as the others`).toBeLessThan(0.002);
  }
  expect(Math.abs(now.radius / was.radius / by - 1), 'and so did the circle').toBeLessThan(0.002);

  // pulled again and undone twice, all of it is back where it was
  await dragScaleHandle(page, 'se', -40, 0);
  await page.evaluate(() => { MB.undo(); MB.undo(); });
  await still(page);
  expect(await ground(), 'undone, it is as it was').toEqual(was);
});

test('an ordinary rectangle widened on a turned map is still a rectangle', async ({ page }) => {
  await start(page);
  const id = await addFeature(page, { type: 'rectangle', name: 'Lot', points: [{ x: 400, y: 300 }, { x: 560, y: 300 }, { x: 560, y: 400 }, { x: 400, y: 400 }] });
  await setCamera(page, 30, 0);
  await still(page);
  await pickForScaling(page, id);
  const was = await sidesOf(page, await ringOf(page, id));
  await dragScaleHandle(page, 'e', 120, 0);
  const ring = await ringOf(page, id);
  expect((await sidesOf(page, ring))[0], 'it grew').toBeGreaterThan(was[0] * 1.2);
  const upright = ring.every((p, i) => { const q = ring[(i + 1) % 4]; return Math.abs(p.lat - q.lat) < 1e-9 || Math.abs(p.lng - q.lng) < 1e-9; });
  expect(upright, 'and every side still runs north or east').toBe(true);
});

test('taking hold of a Scale handle on a tilted map does not make the shape jump', async ({ page }) => {
  await start(page);
  const poly = await aBoxOnTheGround(page);
  await setCamera(page, 0, 50);
  await still(page);
  await pickForScaling(page, poly);
  const was = await sidesOf(page, await ringOf(page, poly));
  for (const h of ['ne', 'se', 'sw', 'e']) {
    const sides = await dragScaleHandle(page, h, 1, 0, async () => {
      const now = await sidesOf(page, await ringOf(page, poly));
      await page.keyboard.press('Escape');
      return now;
    });
    sides.forEach((s, i) => expect(Math.abs(s - was[i]) / was[i], `${h}: a pixel of the pointer is a pixel's worth of side ${i}`).toBeLessThan(0.02));
  }
});

// The world repeats across the screen, and a copy of it is a sideways shift of the picture only while the map is
// flat: turned, the hit test has to ask the engine where it really draws the object in the copy the view shows.
test('an object across the antimeridian is clicked where a turned map draws it', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.setView(0, 179.99, 14));
  await still(page);
  const id = await page.evaluate(() => {
    const f = MB.restoreFeature({ type: 'polygon', name: 'Across', style: MB.deepClone(MB.currentStyle),
      latlngs: [[[0.004, -179.988], [0.004, -179.972], [-0.004, -179.972], [-0.004, -179.988]]] });
    MB.commit('add shape');
    return f.mb.id;
  });
  await still(page);

  for (const [bearing, pitch] of [[0, 0], [40, 0], [73, 40]]) {
    await setCamera(page, bearing, pitch);
    await still(page);
    // Where the map really draws it: its own middle, asked for in each copy of the world, and the one that lands
    // on screen. (A copy is a whole world of longitude; on a turned screen it is nothing as simple as a shift.)
    const seen = await page.evaluate(i => {
      const r = MB.test.ring(i), size = MB.test.size();
      const mid = { lat: r.reduce((n, p) => n + p.lat, 0) / r.length, lng: r.reduce((n, p) => n + p.lng, 0) / r.length };
      for (const copy of [0, 360, -360]) {
        const p = MB.test.toPoint(mid.lat, mid.lng + copy);
        if (p.x > 0 && p.x < size.x && p.y > 0 && p.y < size.y) return { x: p.x, y: p.y };
      }
      return null;
    }, id);
    expect(seen, `the shape is on screen at bearing ${bearing} pitch ${pitch}`).not.toBeNull();
    expect(await pickAt(page, seen), `a click there picks it at bearing ${bearing} pitch ${pitch}`).toBe(id);
  }
});

/* ---------- drawing on a map that is turned and tilted ---------- */

// Every tool draws on the ground: what the preview shows while a shape is being made and what the project is left
// holding are the same places, at any camera.
test('every drawing tool puts the object where its preview was, on a turned and tilted map', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 40);
  await still(page);

  // a line and a shape, point by point: each click's own place is what the object keeps (the last point is the
  // double-click that finishes it, which is the point it lands on too)
  for (const [name, points, type] of [
    ['line', [{ x: 330, y: 250 }, { x: 470, y: 230 }, { x: 540, y: 330 }], 'line'],
    ['polygon', [{ x: 360, y: 380 }, { x: 520, y: 360 }, { x: 500, y: 450 }], 'polygon']
  ]) {
    await tool(page, name);
    const want = [];
    for (const p of points) want.push(await page.evaluate(q => MB.test.toLatLng(q.x, q.y), p));
    for (const p of points.slice(0, -1)) await click(page, p);
    await dblclick(page, points[points.length - 1]);
    await still(page);
    const made = (await features(page)).filter(f => f.type === type).pop();
    expect(made, name + ' was made').toBeTruthy();
    const got = Array.isArray(made.latlngs[0][0]) ? made.latlngs[0] : made.latlngs;
    want.forEach((w, i) => {
      expect(Math.abs(got[i][0] - w.lat), `${name} point ${i} is the ground that was clicked`).toBeLessThan(1e-6);
      expect(Math.abs(got[i][1] - w.lng)).toBeLessThan(1e-6);
    });
  }
});

// A preset shape is a shape on the ground: a box dragged out on a tilted screen would otherwise skew it, and
// "the shape's own proportions with Shift" would mean nothing.
test('a preset shape dragged out on a tilted map keeps its proportions on the ground', async ({ page }) => {
  await start(page);
  // the preset is chosen once, from the palette beside the toolbar
  await page.locator('#shapeBtn').click();
  await page.locator('#shapePalette [data-shape="star"]').click();
  await page.waitForFunction(() => MB.tools.current === 'shape');

  const madeAt = async (bearing, pitch) => {
    await setCamera(page, bearing, pitch);
    await still(page);
    await tool(page, 'shape');
    await drag(page, { x: 360, y: 260 }, { x: 540, y: 400 }, { modifiers: ['Shift'] });
    await still(page);
    const f = (await features(page)).pop();
    const ring = f.latlngs[0].map(p => ({ lat: p[0], lng: p[1] }));
    const sides = await page.evaluate(r => MB.test.sides(r), ring);
    const box = await page.evaluate(r => {
      const lat = r.map(p => p.lat), lng = r.map(p => p.lng);
      const nw = { lat: Math.max(...lat), lng: Math.min(...lng) }, ne = { lat: Math.max(...lat), lng: Math.max(...lng) };
      const sw = { lat: Math.min(...lat), lng: Math.min(...lng) };
      return { w: MB.test.apart(nw, ne), h: MB.test.apart(nw, sw) };
    }, ring);
    return { sides, box };
  };
  const flat = await madeAt(0, 0);
  const tilted = await madeAt(73, 40);
  // the shape itself: the same star, side for side, whatever the camera was when it was drawn
  const ratio = s => s.map(v => v / s[0]);
  ratio(tilted.sides).forEach((v, i) => expect(Math.abs(v - ratio(flat.sides)[i]), 'side ' + i).toBeLessThan(0.05));
  expect(Math.abs(tilted.box.w / tilted.box.h - flat.box.w / flat.box.h), 'and the box it fills is the same shape').toBeLessThan(0.05);
});

// The circle's own line and label, measuring, ink, and a picture put on the ground: each of them a different way
// of reading the ground, and none of them may read the screen instead.
test('a circle, a measurement and a stroke of ink are the ground they were drawn on', async ({ page }) => {
  await start(page);
  await setCamera(page, 73, 40);
  await still(page);

  // a circle: the radius it is saved with is the ground from the center to where the drag ended
  await tool(page, 'circle');
  const center = { x: 420, y: 330 }, edge = { x: 540, y: 330 };
  const want = await page.evaluate(([a, b]) => MB.test.apart(MB.test.toLatLng(a.x, a.y), MB.test.toLatLng(b.x, b.y)), [center, edge]);
  await click(page, center);
  await click(page, edge);
  await still(page);
  const circle = (await features(page)).filter(f => f.type === 'circle').pop();
  expect(circle, 'the circle was made').toBeTruthy();
  expect(Math.abs(circle.radius - want) / want, 'and its radius is the ground that was dragged out').toBeLessThan(0.02);

  // measuring: the length it reads out is the ground between the points
  await tool(page, 'measure-distance');
  const a = { x: 330, y: 420 }, b = { x: 560, y: 300 };
  const span = await page.evaluate(([p, q]) => MB.test.apart(MB.test.toLatLng(p.x, p.y), MB.test.toLatLng(q.x, q.y)), [a, b]);
  await click(page, a);
  await dblclick(page, b);
  await still(page);
  const line = (await features(page)).filter(f => /^measure/.test(f.type)).pop();
  expect(line, 'the measurement was made').toBeTruthy();
  const got = await page.evaluate(r => MB.test.apart({ lat: r[0][0], lng: r[0][1] }, { lat: r[1][0], lng: r[1][1] }), line.latlngs);
  expect(Math.abs(got - span) / span, 'the ground between the two clicks').toBeLessThan(0.02);
});

// A stroke of ink follows the pen across the screen, and a picture is laid on the ground at its own size: two
// different readings of the same map, and neither may be read off a flat screen that is not there.
test('ink follows the pen and a picture lands on the ground, on a turned and tilted map', async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#44aaff"/></svg>';
    MB.state.svgLibrary = { e2e: { id: 'e2e', name: 'Box.svg', kind: 'vector', aspect: 1, dataUrl: MB.svgDataUrl(svg) } };
    if (MB.ui && MB.ui.renderSvgPanel) MB.ui.renderSvgPanel();
  });
  await setCamera(page, 73, 40);
  await still(page);

  // ink: every point of the stroke is the ground the pen was over
  await tool(page, 'annotate');
  const from = { x: 340, y: 300 }, to = { x: 520, y: 380 };
  const ends = await page.evaluate(([a, b]) => [MB.test.toLatLng(a.x, a.y), MB.test.toLatLng(b.x, b.y)], [from, to]);
  await touchDrag(page, from, to, 'pen');
  await still(page);
  const ink = (await features(page)).filter(f => f.type === 'ink').pop();
  expect(ink, 'the stroke was made').toBeTruthy();
  const first = ink.latlngs[0], last = ink.latlngs[ink.latlngs.length - 1];
  expect(Math.abs(first[0] - ends[0].lat), 'it starts under the pen').toBeLessThan(1e-4);
  expect(Math.abs(last[0] - ends[1].lat), 'and ends under it').toBeLessThan(1e-4);
  expect(Math.abs(last[1] - ends[1].lng)).toBeLessThan(1e-4);

  // a picture laid on the ground, as the Images panel's placement default says
  await page.locator('.tabs button[data-tab="svg"]').click();
  await page.locator('#tab-svg [data-mode="ground"]').click();
  await page.locator('#svgDefWidth').fill('500');
  await page.locator('#svgDefWidth').blur();
  await page.locator('#tab-svg .svg-card[data-id="e2e"]').click();
  await page.waitForFunction(() => MB.tools.current === 'svg');
  const at = { x: 430, y: 330 };
  const under = await page.evaluate(p => MB.test.toLatLng(p.x, p.y), at);
  // (The pen's lift swallows the click it leaves behind, and this pen, being only events, leaves none: a click of ours
  // within that moment would be taken for it.)
  await page.waitForFunction(() => !(MB.ink.swallow > Date.now()));
  await click(page, at);
  const pics = async () => (await features(page)).filter(f => f.type === 'svg');
  await expect.poll(async () => (await pics()).length, 'the picture was placed').toBe(1);
  const pic = (await pics())[0];
  expect(pic.svg.mode, 'on the ground, in meters').toBe('ground');
  expect(Math.abs(pic.latlng[0] - under.lat), 'on the ground that was clicked').toBeLessThan(1e-4);
  expect(Math.abs(pic.latlng[1] - under.lng)).toBeLessThan(1e-4);
  // and the box it covers is its own width of ground, however the camera is standing
  const corners = await page.evaluate(i => { const c = MB.test.groundCorners(i); return c; }, pic.id);
  const wide = await page.evaluate(c => MB.test.apart({ lat: c[0][0], lng: c[0][1] }, { lat: c[1][0], lng: c[1][1] }), corners);
  expect(Math.abs(wide - pic.svg.width) / pic.svg.width, 'as wide on the ground as it says it is').toBeLessThan(0.02);
});

// A right-click on a vertex takes it away; a right-drag turns the map, wherever it began. One must not be read as
// the other just because the hand started on a handle.
test('a right-drag that began on a vertex handle turns the map and takes no point away', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', name: 'Route', points: [{ x: 330, y: 260 }, { x: 450, y: 300 }, { x: 540, y: 380 }] });
  await tool(page, 'select');
  await click(page, await hitPoint(page, line));
  await still(page);
  const handle = page.locator('.mb-vertex, .mb-handle, [data-mb-handle]').first();
  const box = await handle.boundingBox();
  expect(box, 'the selected line has handles on its points').toBeTruthy();

  const was = (await ringOf(page, line)).length;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 30, { steps: 10 });
  await page.mouse.up({ button: 'right' });
  await still(page);
  expect((await ringOf(page, line)).length, 'the point is still there').toBe(was);
  expect((await camera(page)).bearing, 'and the map turned, as a right-drag does anywhere').not.toBe(0);

  // while a right-click that stayed still takes the point away, as it always did
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const now = await handle.boundingBox();
  if (now) {
    await page.mouse.click(now.x + now.width / 2, now.y + now.height / 2, { button: 'right' });
    await still(page);
    expect((await ringOf(page, line)).length, 'a right-click on a handle is still a right-click').toBe(was - 1);
  }
});

// Where the system raises the menu at the press (a Mac, Linux), what it asks for waits for the button to come up -
// and the button can come up anywhere on the page. (The menu is raised by hand here, so that it is at the press on
// every system the suite runs on.)
test('a right-drag let go of over the side panel leaves nothing behind for the next click', async ({ page }) => {
  await start(page);
  const line = await addFeature(page, { type: 'line', name: 'Route', points: [{ x: 330, y: 260 }, { x: 450, y: 300 }, { x: 540, y: 380 }] });
  await tool(page, 'select');
  await click(page, await hitPoint(page, line));
  await still(page);
  const was = (await ringOf(page, line)).length;
  const rightDragToPanel = async from => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button: 'right' });
    await page.evaluate(p => document.elementFromPoint(p.x, p.y).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 2 })), from);
    await page.mouse.move(1200, 600, { steps: 4 });
    expect(await page.evaluate(() => !!document.elementFromPoint(1200, 600).closest('#map')), 'off the map').toBe(false);
    await page.mouse.up({ button: 'right' });
    await setCamera(page, 0, 0);
    await still(page);
  };

  const box = await page.locator('.mb-vertex, .mb-handle, [data-mb-handle]').first().boundingBox();
  await rightDragToPanel({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await click(page, { x: 640, y: 480 });
  expect((await ringOf(page, line)).length, 'the point is still there').toBe(was);

  await rightDragToPanel(await at(page, { x: 640, y: 480 }));
  await click(page, { x: 640, y: 480 });
  expect(await page.evaluate(() => MB.contextMenu.isOpen()), 'and a left click opens no menu').toBe(false);
});

// Windows raises the menu where the button comes up, the other systems where it went down: raised by hand here where
// this one does not, so that it is over a layer of the side panel on every system the suite runs on.
test('a right-drag let go of over a layer of the side panel opens no menu, and a right-click on it does', async ({ page }) => {
  await start(page);
  const open = () => page.evaluate(() => MB.contextMenu.isOpen());
  const row = await page.locator('#layerScroll .layer-item').first().boundingBox();
  // (let go of in the middle of a pixel, as happens where the screen is scaled: the menu is told in whole ones)
  const to = { x: Math.round(row.x + row.width / 2) + 0.67, y: Math.round(row.y + row.height / 2) + 0.67 };
  // Each menu is written down the moment it comes, and whether it was kept away once everything has heard it. Where
  // none has come shortly after the release, one is raised - from in the page, while the press is still remembered.
  await page.evaluate(p => {
    window.menus = [];
    window.addEventListener('contextmenu', e => {
      if (!e.target.closest('#layerScroll')) return;
      const menu = { kept: null };
      window.menus.push(menu);
      setTimeout(() => { menu.kept = e.defaultPrevented; });
    }, true);
    window.addEventListener('mouseup', () => setTimeout(() => {
      if (!window.menus.length) document.elementFromPoint(p.x, p.y).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.floor(p.x), clientY: Math.floor(p.y), button: 2 }));
    }, 150), { capture: true, once: true });
  }, to);
  const from = await at(page, { x: 640, y: 480 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => page.evaluate(() => window.menus.map(m => m.kept)), { message: 'one menu, and the browser\'s own is kept away too' }).toEqual([true]);
  expect(await open(), 'no menu of the layer').toBe(false);

  await page.mouse.click(to.x, to.y, { button: 'right' });
  await expect.poll(open, { message: 'a right-click on the layer opens its menu, straight after and on the same pixel' }).toBe(true);
});

// The menu belongs to what was pressed. A drag that ends over something the page draws - a pin, a text, a label -
// did not press it.
test('a right-drag from bare map that ends over an object opens no menu of its', async ({ page }) => {
  await start(page);
  const from = { x: 640, y: 480 };
  for (const spec of [{ type: 'marker', name: 'Depot' }, { type: 'text', text: 'Harbor', name: 'Harbor' }]) {
    await setCamera(page, 0, 0);
    const id = await addFeature(page, Object.assign({ at: { x: 480, y: 300 } }, spec));
    await still(page);
    // the map turns under the hand on the way, so the hand goes to where the object has got to
    const a = await at(page, from);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    for (let i = 0; i < 30; i++) {
      const p = await at(page, await hitPoint(page, id));
      await page.mouse.move(p.x, p.y);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    }
    const p = await at(page, await hitPoint(page, id));
    await page.mouse.move(p.x, p.y);
    expect(await page.evaluate(q => !!document.elementFromPoint(q.x, q.y).closest('.mb-marker-icon, .mb-pin, .mb-text, .mb-text-label'), p),
      spec.type + ': the hand is on it').toBe(true);
    await page.mouse.up({ button: 'right' });
    await still(page);
    expect(await page.evaluate(() => MB.contextMenu.isOpen()), spec.type + ': the drag opens nothing').toBe(false);
    await page.evaluate(i => MB.removeFeature(i, { silent: true }), id);
  }
});

// One press does one thing: it turns the map, or it opens the menu. The two are decided in different places (the
// engine and the app), so a hand that moves about as far as the line between them must not get both, or neither.
test('a right-press turns the map or opens the menu, and never both', async ({ page }) => {
  await start(page);
  const a = await at(page, { x: 480, y: 360 });
  for (const [x, y] of [[3, 3], [4, 0], [5, 0], [4, 4], [5, 5], [6, 0]]) {
    // (turned to begin with: within 7 degrees of north the engine puts a turned map back to north)
    await setCamera(page, 40, 20);
    await still(page);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(a.x + x, a.y + y);
    await page.mouse.up({ button: 'right' });
    await still(page);
    const c = await camera(page), moved = c.bearing !== 40 || c.pitch !== 20;
    expect(await page.evaluate(() => MB.contextMenu.isOpen()), `${x}, ${y}: ${moved ? 'the map moved' : 'the map stood still'}`).toBe(!moved);
    await page.evaluate(() => MB.contextMenu.hide());
  }
});

// The first notch after a pause starts the zoom at once (the engine by itself holds it for 40 ms), a notch is still a
// quarter level, and the ground under the pointer stays there.
test('a notch of the wheel zooms a quarter level about the pointer, and starts at once', async ({ page }) => {
  await start(page);
  const p = { x: 620, y: 260 }, q = await at(page, p);
  await page.mouse.move(q.x, q.y);
  await page.evaluate(() => {
    window.held = [];
    // whether the zoom has begun by the time the engine has read the event
    addEventListener('wheel', () => window.held.push(!MB.test.moving()));
  });
  const under = () => page.evaluate(c => { const l = MB.test.toLatLng(c.x, c.y); return [l.lat, l.lng]; }, p);
  const ground = await under(), zoom = (await view(page)).zoom;
  for (const [turns, notches] of [[-1, 1], [-1, 3], [1, 1], [1, 3]]) {
    const was = (await view(page)).zoom;
    await page.waitForTimeout(500); // a pause: the next notch is a first one
    for (let i = 0; i < notches; i++) { await page.mouse.wheel(0, 120 * turns); await page.waitForTimeout(60); }
    await still(page);
    await expect.poll(async () => (await view(page)).zoom, `${notches} notches`).toBeCloseTo(was - turns * 0.25 * notches, 5);
  }
  expect((await view(page)).zoom, 'there and back').toBeCloseTo(zoom, 5);
  const now = await under();
  expect(Math.hypot(now[0] - ground[0], now[1] - ground[1]), 'the ground under the pointer').toBeLessThan(2e-4);
  expect(await page.evaluate(() => window.held), 'none of them was held back').toEqual([false, false, false, false, false, false, false, false]);
});

// On flat ground the engine's own end of a step - three copies of the camera, for terrain that is not there - is left
// out (js/mapkit/map.js, leaveOutTheLift). Where a movement ends must not depend on that. No two gestures of a hand are
// the same twice, so it is not two runs that are compared: after every step of every movement the engine's own way is
// taken as well (MB.test.cameraSteps), and it must find nothing to change, to the last digit of the last matrix.
test('no step of any movement copies the camera, and the engine\'s own way would end each in the same place', async ({ page, context }) => {
  await start(page);
  await page.evaluate(() => MB.test.cameraSteps());
  const seen = async what => {
    await still(page);
    const s = await page.evaluate(() => MB.test.cameraSteps());
    expect(s.steps, what + ': the camera moved').toBeGreaterThan(0);
    expect({ copies: s.copies, changed: s.changed }, `${what}, ${s.steps} steps`).toEqual({ copies: 0, changed: 0 });
  };
  await drag(page, { x: 640, y: 260 }, { x: 420, y: 400 }, { steps: 6 });
  await seen('a flick and its glide');
  const box = await page.locator('#map').boundingBox(), cdp = await context.newCDPSession(page);
  const fingers = (type, apart, deg) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [0, 180].map((d, id) => ({
    id, x: Math.round(box.x + 480 + apart * Math.cos((d + deg) * Math.PI / 180)), y: Math.round(box.y + 340 + apart * Math.sin((d + deg) * Math.PI / 180)) })) });
  await fingers('touchStart', 60, 0);
  for (let i = 1; i <= 12; i++) await fingers('touchMove', 60 + i * 7, i * 5);
  await fingers('touchEnd');
  await seen('two fingers apart and round');
  expect((await camera(page)).bearing, 'which did turn the map').not.toBe(0);
  await drag(page, { x: 480, y: 360 }, { x: 600, y: 260 }, { modifiers: ['Control'] });
  await seen('a turn and a tilt');
  await drag(page, { x: 480, y: 360 }, { x: 560, y: 300 }, { steps: 6 });
  await seen('a flick of a turned and tilted map');
  const p = await at(page, { x: 600, y: 300 });
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, -240);
  await page.evaluate(() => MB.test.setCamera(200, 20)); // a camera set from outside, in the middle of the zoom
  await seen('a wheel, broken into');
  await page.evaluate(() => { MB.test.setCamera(0, 0); MB.test.setView(84.9, 179.99, 4); });
  await seen('a jump to the edge of the world');
  await drag(page, { x: 640, y: 260 }, { x: 420, y: 440 }, { steps: 6 });
  await seen('a drag over the antimeridian and against the pole');
  await page.locator('[data-mb-act="zoom-in"]').click();
  await seen('the + button');
});

test('with terrain in the engine its camera steps are its own again, and without it they are not', async ({ page }) => {
  await start(page);
  await page.evaluate(() => MB.test.cameraSteps());
  const copies = async () => {
    await drag(page, { x: 560, y: 300 }, { x: 480, y: 360 });
    await still(page);
    const s = await page.evaluate(() => MB.test.cameraSteps());
    expect(s.steps).toBeGreaterThan(0);
    return s.copies / s.steps;
  };
  expect(await copies(), 'flat').toBe(0);
  expect(await page.evaluate(() => MB.test.engineTerrain(true))).toBe(true);
  expect(await copies(), 'terrain').toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => MB.test.engineTerrain(false))).toBe(false);
  await page.evaluate(() => MB.test.cameraSteps()); // (taking it off is a step of its own)
  expect(await copies(), 'flat again').toBe(0);
});
