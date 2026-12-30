// 3D ground in a real browser: up only while the map is tilted, everything drawn lying on it where the eye sees it, what
// is clicked and drawn landing on the place under the pointer, and the flat map untouched by it. (Run with: npm run e2e)
//
// The service is answered from this file with hills built here (support/ramp.js).
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, still, at, click, drag } = require('./support/app');
const { hillPng, flatPng } = require('./support/ramp');

guard(test);

const HOST = 'https://tiles.mapterhorn.com/**';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
const HILLS = z => hillPng(512, 900, z), DEAD_SEA = () => flatPng(512, -400);
const ground = page => page.evaluate(() => MB.test.ground());
const camera = (page, bearing, pitch) => page.evaluate(([b, p]) => MB.test.setCamera(b, p), [bearing, pitch]);
const point = (page, ll) => page.evaluate(p => MB.test.toPoint(p.lat, p.lng), ll);
const place = (page, p) => page.evaluate(q => MB.test.toLatLng(q.x, q.y), p);
const off = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const features = page => page.evaluate(() => MB.serializeProject().features);

// The app over hills 900 m high, 3D switched on. Zoom 12: tiles of about ten kilometers, some of each in view.
async function hills(page, body) {
  await start(page, { tiles: true });
  const asked = [];
  await page.route(HOST, r => { asked.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: (body || HILLS)(Number(/\/(\d+)\/\d+\/\d+\.webp/.exec(r.request().url())[1])) }); });
  await page.evaluate(() => MB.test.setView(40, -100, 12));
  return asked;
}
async function up(page, bearing, pitch) {
  await page.evaluate(() => MB.terrain.setThreeD(true));
  await camera(page, bearing, pitch);
  await settled(page);
}
async function settled(page) {
  await still(page);
  await page.waitForFunction(() => MB.test.ground().up && MB.test.ground().whole);
  await still(page);
}
// A drag that is held still before it is let go: the map stays where it was put, on a slow machine too, without a glide.
async function pull(page, from, to, meanwhile) {
  const a = await at(page, from), b = await at(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.waitForTimeout(300);
  if (meanwhile) await meanwhile();
  await page.mouse.up();
}
// Switched off while the map is tilted, the ground sinks first.
const gone = page => page.waitForFunction(() => !MB.test.ground().up);
const add = (page, list) => page.evaluate(fs => fs.forEach(f => MB.restoreFeature(Object.assign({ layerId: MB.activeLayer().id, style: Object.assign({}, MB.currentStyle) }, f))), list);

test('switched on, a flat map is tilted and the ground stands up; flat again nothing of it is left on the map', async ({ page }) => {
  const asked = await hills(page);
  expect(await ground(page)).toMatchObject({ up: false, engine: false, sources: 0 });
  await page.locator('.tabs button[data-tab="settings"]').click();
  await page.locator('#setThreeD').check();
  await settled(page);
  expect(await page.evaluate(() => MB.test.camera())).toEqual({ bearing: 0, pitch: 50 });
  expect(await ground(page)).toMatchObject({ up: true, engine: true, share: 1, held: false, sources: 1 });
  expect((await ground(page)).high).toBeGreaterThan(500);
  expect(new Set(asked).size, 'each tile once').toBe(asked.length);
  await expect(page.locator('[data-mb="credits"]')).toContainText('Mapterhorn, Copernicus GLO-30');

  await camera(page, 0, 0);
  await still(page);
  expect(await ground(page)).toMatchObject({ up: false, engine: false, middle: 0, held: false });
  await camera(page, 0, 40);
  await settled(page);
  await page.locator('#setThreeD').uncheck();
  await gone(page);
  expect(await ground(page), 'and switched off nothing at all').toMatchObject({ up: false, engine: false, sources: 0 });
});

test('a pixel read is the place drawn there, at every tilt and turn', async ({ page }) => {
  await hills(page);
  for (const [bearing, pitch] of [[0, 5], [0, 30], [135, 30], [0, 60], [-60, 60]]) {
    await up(page, bearing, pitch);
    expect(await page.evaluate(() => MB.test.thereAndBack()), bearing + '/' + pitch).toBeLessThan(0.5);
    // and the engine, which draws it, has the place at the same pixel
    const p = { x: 420, y: 330 }, ll = await place(page, p);
    expect(off(await page.evaluate(q => MB.test.enginePoint(q.lat, q.lng), ll), p), 'the engine agrees').toBeLessThan(1);
  }
});

test('the camera goes on evenly as the ground comes up and goes down, above and below the sea', async ({ page }) => {
  for (const body of [HILLS, DEAD_SEA]) {
    await hills(page, body);
    await up(page, 0, 40);
    // down through nought and up again in small steps: no step of the camera is out of line with the ones beside it
    const steps = await page.evaluate(async () => {
      const out = [], frame = () => new Promise(r => requestAnimationFrame(r));
      for (const pitch of [6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6]) {
        MB.test.setCamera(0, pitch); await frame(); await frame();
        out.push(Object.assign({ zoom: MB.test.view().zoom, share: MB.test.ground().share }, MB.test.eye()));
      }
      return out;
    });
    const heights = steps.map(s => s.up), span = Math.max(...heights) - Math.min(...heights);
    for (let i = 1; i < steps.length; i++) expect(Math.abs(heights[i] - heights[i - 1]), 'step ' + i).toBeLessThan(Math.max(120, span / 2));
    expect(steps[6].share).toBe(0);
    expect(new Set(steps.map(s => s.zoom.toFixed(6))).size, 'and the zoom is left alone').toBe(1);
  }
});

test('an animation carries the middle over the ground: no jump at its end, nor as the map comes flat', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const run = what => page.evaluate(async what => {
    const out = [];
    if (what === 'flat') MB.test.tiltTo(0); else MB.test.glideTo(40.03, -100.05, 12);
    for (let still = 0; still < 6;) {
      await new Promise(r => requestAnimationFrame(r));
      out.push({ up: MB.test.eye().up, middle: MB.test.ground().middle, zoom: MB.test.view().zoom, moving: MB.test.moving() });
      still = MB.test.moving() ? 0 : still + 1;
    }
    return out;
  }, what);
  for (const what of ['flight', 'flat']) {
    const steps = await run(what), last = steps[steps.length - 1], arrived = steps.findIndex(s => !s.moving);
    expect(arrived, what).toBeGreaterThan(2);
    // the frame before it stood still is where it stands: easing out, the last step is a small one
    expect(Math.abs(steps[arrived - 1].middle - last.middle), what + ': the middle').toBeLessThan(40);
    expect(Math.abs(steps[arrived - 1].up - last.up), what + ': the camera').toBeLessThan(60);
    expect(steps.every(s => Math.abs(s.zoom - 12) < 1e-6), what + ': the zoom').toBe(true);
  }
  expect(await ground(page)).toMatchObject({ up: false, middle: 0, held: false });
});

// Level ground far above the sea, or below it: nothing there is a reason to move the camera nearer or farther off.
for (const height of [0, 200, 1600, 4000, -400]) {
  test('the zoom is the one before after tilting, untilting and switching off, at ' + height + ' m', async ({ page }) => {
    await hills(page, () => flatPng(512, height));
    const now = () => page.evaluate(() => ({ zoom: MB.test.view().zoom, pitch: MB.test.camera().pitch, middle: Math.round(MB.test.ground().middle) || 0 }));
    const flat = async () => { await page.evaluate(() => MB.test.tiltTo(0)); await page.waitForFunction(() => !MB.test.camera().pitch); await still(page); };
    for (const [i, zoom] of [13, 14, 15, 16, 17, 18, 19].entries()) {
      const same = async (what, more) => { const v = await now(); expect(Math.abs(v.zoom - zoom), 'zoom ' + zoom + ', ' + what + ': ' + v.zoom.toFixed(2)).toBeLessThan(0.01); if (more) expect(v, what).toMatchObject(more); };
      await page.evaluate(([z, i]) => MB.test.setView(40 + i * 0.4, -100, z), [zoom, i]);
      await page.evaluate(() => MB.terrain.setThreeD(true));
      await page.waitForFunction(() => MB.test.camera().pitch === 50);
      await settled(page);
      await same('switched on', { pitch: 50, middle: height });
      await flat();
      await same('flat', { middle: 0 });
      // tilted by hand, new ground under it
      await page.evaluate(([z, i]) => MB.test.setView(40 + i * 0.4, -101, z), [zoom, i]);
      await drag(page, { x: 420, y: 420 }, { x: 420, y: 320 }, { modifiers: ['Control'], steps: 20 });
      await settled(page);
      await same('tilted by hand', { middle: height });
      expect((await now()).pitch, 'and it tilts as far as the hand went').toBeGreaterThan(30);
      await page.evaluate(() => MB.terrain.setThreeD(false));
      await gone(page);
      await same('switched off', { middle: 0 });
      await flat();
    }
  });
}

test('a pin on a crest dragged by its head goes as far as the pointer', async ({ page }) => {
  await hills(page, z => hillPng(512, 3000, z));
  await up(page, 0, 60);
  // the top of a hill of level 12: behind the pin's head is ground kilometers away
  const n = 4096, x = Math.floor(80 / 360 * n), y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + 40 * Math.PI / 360)) / Math.PI) / 2 * n);
  const top = { lat: 360 / Math.PI * Math.atan(Math.exp((1 - 2 * (y + 0.48) / n) * Math.PI)) - 90, lng: (x + 0.5) / n * 360 - 180 };
  await page.evaluate(p => MB.test.setView(p.lat, p.lng, 13), top);
  await settled(page);
  for (const [id, what] of [['pin', { type: 'marker' }], ['text', { type: 'text', text: 'Top' }]]) {
    await add(page, [Object.assign({ id, latlng: [top.lat, top.lng] }, what)]);
    await page.evaluate(() => { MB.state.snapping = false; MB.tools.set('select'); });
    await still(page);
    const foot = await point(page, top), head = await page.evaluate(i => MB.test.hitPoint(i), id);
    await click(page, head);
    await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id)).toBe(id);
    await page.evaluate(() => MB.tools.set('move'));
    await drag(page, head, { x: head.x + 12, y: head.y + 9 });
    const now = (await features(page)).find(f => f.id === id).latlng, at = await point(page, { lat: now[0], lng: now[1] });
    expect(off(at, { x: foot.x + 12, y: foot.y + 9 }), id + ' is as far on as the pointer').toBeLessThan(2);
    await page.evaluate(i => MB.removeFeature(i), id);
  }
});

test('heights that arrive during a drag do not move what is held; they are there when it is let go', async ({ page }) => {
  await start(page, { tiles: true });
  let let_in = null; const waits = new Promise(r => { let_in = r; });
  await page.route(HOST, async r => { await waits; return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }); });
  await page.evaluate(() => MB.test.setView(40, -100, 12));
  await page.evaluate(() => MB.terrain.setThreeD(true));
  await page.waitForFunction(() => MB.test.camera().pitch === 50);
  await still(page);
  const ring = await Promise.all([{ x: 320, y: 300 }, { x: 460, y: 300 }, { x: 460, y: 400 }].map(p => place(page, p)));
  await add(page, [{ id: 'area', type: 'polygon', latlngs: [ring.map(p => [p.lat, p.lng])] }]);
  await click(page, { x: 430, y: 330 });
  await page.evaluate(() => MB.tools.set('move'));
  const from = await at(page, { x: 430, y: 330 }), a = await place(page, { x: 430, y: 330 }), b = await place(page, { x: 450, y: 340 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 5, { steps: 4 });
  let_in();
  await page.waitForTimeout(700);
  expect((await ground(page)).high, 'the ground stands still').toBe(0);
  await page.mouse.move(from.x + 20, from.y + 10, { steps: 4 });
  await page.mouse.up();
  const now = await page.evaluate(() => MB.test.ring('area'));
  now.forEach((p, i) => { expect(p.lat - ring[i].lat).toBeCloseTo(b.lat - a.lat, 5); expect(p.lng - ring[i].lng).toBeCloseTo(b.lng - a.lng, 5); });
  await expect.poll(async () => Math.round((await ground(page)).high)).toBe(1500);
});

// How each is drawn between two pixels with one press: a finger is played, the others are the mouse.
const DRAWN = {
  'a preset shape': { go: () => { MB.settings.shapePreset = 'hexagon'; MB.tools.set('shape'); }, type: 'polygon' },
  'ink': { go: () => MB.tools.set('annotate'), key: 'Shift', type: 'ink' },
  'a rectangle by finger': { go: () => { MB.settings.rectMode = 'corner'; MB.tools.set('rectangle'); }, finger: true }
};
for (const [what, how] of Object.entries(DRAWN)) {
  test('heights that arrive while ' + what + ' is drawn do not bend it', async ({ page }) => {
    await start(page, { tiles: true });
    let give = null; const waits = new Promise(r => { give = r; });
    await page.route(HOST, async r => { await waits; return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }); });
    await page.evaluate(() => { MB.state.snapping = false; MB.test.setView(40, -100, 12); MB.terrain.setThreeD(true); });
    await page.waitForFunction(() => MB.test.camera().pitch === 50);
    await still(page);
    const A = { x: 300, y: 260 }, B = { x: 470, y: 420 }, a = await place(page, A), b = await place(page, B), from = await at(page, A), to = await at(page, B);
    await page.evaluate(how.go);
    const finger = (type, p) => page.evaluate(([t, x, y]) => (t === 'pointerdown' ? document.elementFromPoint(x, y) : window.fingerOn).dispatchEvent(Object.assign(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, button: t === 'pointermove' ? -1 : 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y }))), [type, p.x, p.y]);
    const between = k => ({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
    if (how.finger) { await page.evaluate(p => { window.fingerOn = document.elementFromPoint(p.x, p.y); }, from); await finger('pointerdown', from); await finger('pointermove', between(0.3)); }
    else { if (how.key) await page.keyboard.down(how.key); await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(between(0.3).x, between(0.3).y, { steps: 4 }); }
    give();
    await page.waitForTimeout(700);
    expect((await ground(page)).high, 'the ground stands still').toBe(0);
    if (how.finger) { await finger('pointermove', to); await finger('pointerup', to); }
    else { await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up(); if (how.key) await page.keyboard.up(how.key); }
    await expect.poll(async () => (await features(page)).length).toBe(1);
    const pts = (await features(page))[0].latlngs.flat(how.type === 'ink' ? 0 : 1), lats = pts.map(p => p[0]), lngs = pts.map(p => p[1]);
    const near = (got, want) => expect(Math.abs(got - want), what).toBeLessThan(2e-4); // (a pixel and a half)
    near(Math.max(...lats), a.lat); near(Math.min(...lats), b.lat); near(Math.min(...lngs), Math.min(a.lng, b.lng)); near(Math.max(...lngs), Math.max(a.lng, b.lng));
    await expect.poll(async () => Math.round((await ground(page)).high), 'and then they come').toBe(1500);
  });
}

test('the graphics context lost under a drag: the ground is up again before it is let go', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const p = { x: 420, y: 330 }, ll = await place(page, p);
  await add(page, [{ id: 'pin', type: 'marker', latlng: [ll.lat, ll.lng] }]);
  await still(page);
  await page.evaluate(() => { MB.state.snapping = false; MB.selectFeature(null); MB.tools.set('select'); });
  const head = await page.evaluate(() => MB.test.hitPoint('pin'));
  await click(page, head);
  const from = await at(page, head);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12, from.y + 8, { steps: 4 });
  expect(await page.evaluate(() => MB.edit.busy())).toBe(true);
  await page.evaluate(() => MB.test.withoutGraphics(() => {}));
  await expect.poll(async () => { const g = await ground(page); return [g.up, g.high > 500]; }).toEqual([true, true]);
  await page.mouse.up();
});

test('heights that come late raise the ground little by little, and the middle of the map with it', async ({ page }) => {
  await start(page, { tiles: true });
  let give = null; const waits = new Promise(r => { give = r; });
  await page.route(HOST, async r => { await waits; return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }); });
  await page.evaluate(() => MB.test.setView(40, -100, 12));
  await page.evaluate(() => MB.terrain.setThreeD(true));
  await page.waitForFunction(() => MB.test.camera().pitch === 50);
  await still(page);
  const seen = page.evaluate(() => new Promise(done => {
    const list = [], end = performance.now() + 8000;
    const look = () => { const g = MB.test.ground(); list.push(g.middle); if (g.middle > 1499.5 || performance.now() > end) done(list); else requestAnimationFrame(look); };
    look();
  }));
  give();
  const list = await seen;
  expect(Math.round(list[list.length - 1])).toBe(1500);
  expect(list.filter(h => h > 1 && h < 1499).length, 'on the way it is seen in between').toBeGreaterThan(3);
  list.forEach((h, i) => { if (i) expect(h, 'and never sinks').toBeGreaterThanOrEqual(list[i - 1] - 0.01); });
  expect(await page.evaluate(() => MB.test.view().zoom)).toBeCloseTo(12, 5);
});

// Close to the ground the middle of the map is a few hundred meters below the camera, and heights of more than that come
// while the camera is turned: before the drag, in the middle of it, and in the glide after it.
for (const zoom of [16, 17, 18]) {
  for (const how of ['little by little', 'at once']) {
    test('at zoom ' + zoom + ' heights that come ' + how + ' around a Ctrl+drag change neither the zoom nor the tilt', async ({ page }) => {
      await start(page, { tiles: true });
      if (how === 'at once') await page.evaluate(() => { MB.kit.terrain.riseMs = 1; });
      let give = null, waits = null;
      await page.route(HOST, async r => { await waits; return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }); });
      const moments = ['before', 'during', 'after'];
      for (const when of moments) {
        waits = new Promise(r => { give = r; });
        await page.evaluate(([lng, z]) => { MB.terrain.setThreeD(false); MB.test.setCamera(0, 0); MB.test.setView(40, lng, z); MB.terrain.setThreeD(true); MB.test.setCamera(0, 45); }, [-100 + 90 * moments.indexOf(when), zoom]);
        await page.waitForTimeout(400); // (all are asked for, and none is here)
        expect(await ground(page)).toMatchObject({ up: true, middle: 0 });
        const a = await at(page, { x: 520, y: 380 });
        if (when === 'before') { give(); await page.waitForTimeout(60); }
        await page.keyboard.down('Control');
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) { await page.mouse.move(a.x + i * 8, a.y - i * 3); await page.waitForTimeout(16); if (when === 'during' && i === 6) give(); }
        await page.mouse.up();
        await page.keyboard.up('Control');
        if (when === 'after') give();
        await expect.poll(async () => Math.round((await ground(page)).middle), when).toBe(1500);
        await still(page);
        expect(await page.evaluate(() => MB.test.view().zoom), when + ', as it is shown').toBeCloseTo(zoom, 5);
        expect((await page.evaluate(() => MB.test.camera())).pitch, when).toBeGreaterThan(50);
        await camera(page, 0, 0);
        await still(page);
        expect(await page.evaluate(() => MB.test.view().zoom), when + ', flat').toBeCloseTo(zoom, 5);
      }
    });
  }
}

test('dragged onto ground whose heights arrive meanwhile, the camera stays where it is', async ({ page }) => {
  await start(page, { tiles: true });
  // the tiles north of 40.0 or so are held back: the middle starts a little south of the edge
  const row = 1551, edge = Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 4096))) * 180 / Math.PI;
  let give = null; const waits = new Promise(r => { give = r; });
  await page.route(HOST, async r => { const [z, y] = /(\d+)\/\d+\/(\d+)\.webp/.exec(r.request().url()).slice(1).map(Number); if (z === 12 && y < row) await waits; return r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }); });
  await page.evaluate(([lat, z]) => { MB.test.setView(lat, -100, z); MB.terrain.setThreeD(true); MB.test.setCamera(0, 45); }, [edge - 0.0005, 17]);
  await expect.poll(async () => Math.round((await ground(page)).middle)).toBe(1500);
  await still(page);
  let there = null, come = null;
  await pull(page, { x: 420, y: 250 }, { x: 420, y: 480 }, async () => {
    there = await ground(page);
    give();
    await page.waitForFunction(() => MB.test.ground().whole);
    await page.waitForTimeout(200);
    come = await ground(page);
  });
  expect(there.under, 'the heights there were not here').toBe(0);
  expect([Math.round(come.under), Math.round(come.middle)], 'and are, with the button still down').toEqual([1500, 1500]);
  await still(page);
  expect(await page.evaluate(() => MB.test.view().zoom)).toBeCloseTo(17, 2);
});

test('a map dragged on and on gets its heights meanwhile, and its zoom stays', async ({ page }) => {
  await start(page, { tiles: true });
  await page.route(HOST, r => r.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: flatPng(512, 1500) }));
  await page.evaluate(() => MB.test.setView(40, -100, 17));
  const a = await at(page, { x: 420, y: 300 });
  await page.evaluate(() => { MB.terrain.setThreeD(true); MB.test.setCamera(0, 45); });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  let high = 0;
  for (let i = 1; i <= 100 && high < 1499; i++) { await page.mouse.move(a.x + i, a.y + i); await page.waitForTimeout(30); high = (await ground(page)).middle; }
  expect(Math.round(high), 'with the button still down').toBe(1500);
  await page.mouse.up();
  await still(page);
  expect(await page.evaluate(() => MB.test.view().zoom)).toBeCloseTo(17, 5);
});

test('the scale bar says the scale of the map, not of the slope across the middle of it', async ({ page }) => {
  await hills(page, z => hillPng(512, 3000, z));
  await up(page, 30, 60);
  for (const [lat, lng] of [[40, -100], [40.02, -100.03], [40.05, -100.08], [40.09, -99.95]]) {
    await page.evaluate(p => MB.test.setView(p[0], p[1], 13), [lat, lng]);
    await settled(page);
    const said = await page.evaluate(() => {
      const el = document.querySelector('.mb-scale'), text = el.querySelector('.mb-scale-labels').lastChild.textContent;
      const v = parseFloat(text.replace(/[^\d.]/g, '')) * (/km/.test(text) ? 1000 : 1);
      return v / parseFloat(el.style.width);
    });
    const real = 156543.034 * Math.cos(lat * Math.PI / 180) / Math.pow(2, 13);
    expect(Math.abs(said / real - 1), said + ' and ' + real + ' m a pixel').toBeLessThan(0.02);
  }
});

test('a corner pulled a few pixels makes a shape a little larger, on a crest too', async ({ page }) => {
  await hills(page, z => hillPng(512, 1600, z));
  await up(page, 0, 60);
  await page.evaluate(() => { MB.test.setView(40, -100, 13); MB.state.snapping = false; });
  await settled(page);
  const size = () => page.evaluate(() => { const r = MB.test.ring('a'), of = k => { const v = r.map(p => p[k]); return Math.max(...v) - Math.min(...v); }; return [of('lat'), of('lng')]; });
  for (let k = 0; k < 14; k++) {
    const c = { x: 330 + k * 28, y: 300 + (k % 4) * 45 };
    const ring = await Promise.all([[-50, -30], [50, -30], [50, 30], [-50, 30]].map(([x, y]) => place(page, { x: c.x + x, y: c.y + y })));
    await add(page, [{ id: 'a', type: 'polygon', latlngs: [ring.map(p => [p.lat, p.lng])] }]);
    await click(page, c);
    await page.evaluate(() => MB.tools.set('scale'));
    const h = await page.locator('.mb-scale-h[data-h="ne"]').boundingBox();
    const was = await size();
    await page.mouse.move(h.x + 4, h.y + 4);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(h.x + 4 + i, h.y + 4 - i);
      (await size()).forEach((v, j) => expect(v / was[j], 'shape ' + k + ', ' + i + ' pixels').toBeLessThan(1.35));
    }
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.evaluate(() => { MB.tools.set('select'); MB.removeFeature('a'); });
  }
});

test('the zoom read out is the one that was chosen, and + goes on from it, whatever the hills did', async ({ page }) => {
  await hills(page);
  await page.evaluate(() => MB.test.setView(40.03, -100.05, 12));
  await up(page, 0, 50);
  for (const to of [{ x: 520, y: 460 }, { x: 330, y: 400 }]) { await pull(page, { x: 420, y: 330 }, to); await settled(page); }
  const camera = await page.evaluate(() => MB.test.view().zoom);
  expect(camera).not.toBe(12);
  await expect(page.locator('.mb-status .zoom')).toHaveAttribute('title', 'Zoom 12');
  expect(await page.evaluate(() => MB.serializeProject().view.zoom), 'and saved').toBe(12);
  await page.locator('.mb-zoomctl a').first().click();
  await still(page);
  await expect(page.locator('.mb-status .zoom')).toHaveAttribute('title', 'Zoom 13');
  expect(await page.evaluate(() => MB.chosenZoom())).toBe(13);
  expect(await page.evaluate(() => MB.test.view().zoom) - camera, 'the picture by one level too').toBeCloseTo(1, 5);
});

test('a grid\'s figures stand on their lines, over hill and valley, and move to the rails when the hills come up', async ({ page }) => {
  await hills(page, z => hillPng(512, 2500, z));
  for (const labels of ['edges', 'center']) {
    await page.evaluate(l => { MB.grids.setSystem('latlon'); MB.grids.setLabels(l); }, labels);
    for (const bearing of [0, 40]) {
      await up(page, bearing, 55);
      await page.waitForTimeout(250); // (told once the ground rests)
      const seen = await page.evaluate(() => { const s = MB.grids.spots(); return MB.test.gridLabels().map(l => Object.assign({ x: l.at.x - s.x, y: l.at.y - s.y }, l)); });
      expect(seen.length, labels + ' at ' + bearing).toBeGreaterThan(3);
      for (const l of seen) {
        const v = parseFloat(l.text) * (/[SW]/.test(l.text) ? -1 : 1);
        expect(Math.abs((/[NS]/.test(l.text) ? l.ll.lat : l.ll.lng) - v), l.text + ' is on its line').toBeLessThan(1e-4);
        expect(Math.abs(l.cls === 'v' ? l.y : l.x), l.text + ' is at its rail').toBeLessThan(3);
        expect(await page.evaluate(p => MB.test.inSight(p.lat, p.lng), l.ll), l.text + ' is on a slope that is seen').toBe(true);
      }
    }
    await page.evaluate(() => { MB.terrain.setThreeD(false); });
    await gone(page);
    await page.evaluate(() => MB.test.setCamera(0, 0));
  }
  // the MGRS grid goes the same way
  await page.evaluate(() => MB.grids.setSystem('mgrs'));
  await up(page, 20, 55);
  await page.waitForTimeout(250);
  const mgrs = await page.evaluate(() => { const s = MB.grids.spots(); return MB.test.gridLabels().filter(l => l.cls === 'v' || l.cls === 'h').map(l => [l.text, l.cls === 'v' ? l.at.y - s.y : l.at.x - s.x, MB.mgrs.toUtm(l.ll.lat, l.ll.lng, 14)]); });
  expect(mgrs.length).toBeGreaterThan(3);
  for (const [text, away, u] of mgrs) {
    expect(Math.abs(away), text).toBeLessThan(3);
    const near = v => Math.abs(((v / 1000) % 100 + 100 - Number(text)) % 100), on = v => Math.min(near(v), 100 - near(v));
    expect(Math.min(on(u.e), on(u.n)), text + ' km is on its line').toBeLessThan(0.02);
  }
});

test('a grid\'s figures stand on their lines also over ground that was seen before', async ({ page }) => {
  await hills(page, z => hillPng(512, 2500, z));
  await up(page, 20, 60);
  for (const system of ['latlon', 'mgrs']) {
    await page.evaluate(s => MB.grids.setSystem(s), system);
    // left for a place far off, and back: at once, and as a project opens it
    const saved = await page.evaluate(() => JSON.parse(JSON.stringify(MB.serializeProject())));
    for (const back of ['by the view', 'by the project']) {
      await page.evaluate(() => MB.test.setView(43, -104, 12));
      await settled(page);
      await page.waitForTimeout(400);
      await page.evaluate(([how, p]) => { if (how === 'by the view') MB.test.setView(40, -100, 12); else MB.loadProject(p); }, [back, saved]);
      await settled(page);
      await page.waitForTimeout(400);
      const away = await page.evaluate(() => { const s = MB.grids.spots(); return MB.test.gridLabels().filter(l => l.cls === 'v' || l.cls === 'h').map(l => [l.text, l.cls === 'v' ? l.at.y - s.y : l.at.x - s.x]); });
      expect(away.length, system + ' ' + back).toBeGreaterThan(3);
      for (const [text, d] of away) expect(Math.abs(d), system + ' ' + back + ', ' + text).toBeLessThan(3);
    }
  }
});

for (const zoom of [12, 15]) {
  test('a view saved on hills is the view it opens with, zoom ' + zoom, async ({ page }) => {
    await hills(page);
    await page.evaluate(z => MB.test.setView(40.03, -100.05, z), zoom);
    await up(page, 25, 50);
    for (const to of [{ x: 520, y: 460 }, { x: 330, y: 400 }]) { await pull(page, { x: 420, y: 330 }, to); await settled(page); }
    const spots = [{ x: 200, y: 150 }, { x: 700, y: 150 }, { x: 700, y: 600 }, { x: 200, y: 600 }], there = await Promise.all(spots.map(p => place(page, p)));
    const was = await page.evaluate(() => MB.test.view().zoom), saved = await page.evaluate(() => JSON.parse(JSON.stringify(MB.serializeProject())));
    expect(saved.view.zoom, 'what an earlier version reads').toBe(zoom);
    expect(Math.abs(saved.view.groundZoom - zoom)).toBeGreaterThan(0.001);
    expect(await page.evaluate(p => MB.projectForFile(p).view, saved)).toEqual(saved.view);
    for (const from of ['a flat map', 'ground standing already']) {
      if (from === 'a flat map') { await page.evaluate(() => { MB.newProject(); MB.test.setCamera(0, 0); MB.test.setView(41, -99, 9); }); await gone(page); }
      await page.evaluate(p => MB.loadProject(p), saved);
      await settled(page);
      expect(await page.evaluate(() => MB.test.view().zoom), from).toBeCloseTo(was, 5);
      for (const [i, ll] of there.entries()) expect(off(await point(page, ll), spots[i]), from + ': each place where it was').toBeLessThan(2);
      await expect(page.locator('.mb-status .zoom')).toHaveAttribute('title', 'Zoom ' + zoom);
    }
    await page.evaluate(() => MB.test.tiltTo(0));
    await page.waitForFunction(() => !MB.test.camera().pitch);
    await still(page);
    const flat = await page.evaluate(() => MB.serializeProject().view);
    expect([flat.zoom, 'groundZoom' in flat], 'flat there is nothing more to say').toEqual([zoom, false]);
  });
}

// The middle of a tile of level 12: the top of a hill (hillPng).
const TOP = { lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * 1550.5 / 4096))) * 180 / Math.PI, lng: 910.5 / 4096 * 360 - 180 };
const SPOTS = [{ x: 200, y: 330 }, { x: 420, y: 330 }, { x: 700, y: 600 }, { x: 200, y: 600 }];
// Tilted by Ctrl+drag until the hill before it covers the middle, the map looks at that hill: more than a level nearer.
test('a view of a hill that came before the middle is the view it opens with', async ({ page }) => {
  await hills(page, () => hillPng(512, 3000, 12));
  // (a little down the far side of the top)
  await page.evaluate(([lat, lng]) => MB.test.setView(lat, lng, 17), [TOP.lat + 850 / 111320, TOP.lng]);
  await up(page, 0, 45);
  await page.keyboard.down('Control');
  await pull(page, { x: 420, y: 330 }, { x: 420, y: 230 });
  await page.keyboard.up('Control');
  await pull(page, { x: 420, y: 330 }, { x: 460, y: 330 }); // (what the map looks at is reckoned at the end of a drag, or of a glide)
  await settled(page);
  const there = await Promise.all(SPOTS.map(p => place(page, p)));
  const saved = await page.evaluate(() => JSON.parse(JSON.stringify(MB.serializeProject())));
  expect(saved.view.zoom).toBe(17);
  expect(saved.view.groundZoom - 17, 'nearer by').toBeGreaterThan(1.1);
  await page.evaluate(() => { MB.newProject(); MB.test.setCamera(0, 0); MB.test.setView(41, -99, 9); });
  await gone(page);
  await page.evaluate(p => MB.loadProject(p), saved);
  await settled(page);
  expect(await page.evaluate(() => MB.test.view().zoom)).toBeCloseTo(saved.view.groundZoom, 5);
  for (const [i, ll] of there.entries()) expect(off(await point(page, ll), SPOTS[i]), 'spot ' + i).toBeLessThan(2);
});

// Turned in a deep valley until a mountain stands before the camera, the map looks at its side: levels nearer than the 14
// that was chosen.
async function facing(page) {
  await hills(page, () => hillPng(512, 3500, 12));
  // (four kilometers north and as many east of the top, and the camera behind it once turned to the northeast)
  await page.evaluate(([lat, lng]) => MB.test.setView(lat, lng, 14), [TOP.lat + 4000 / 111320, TOP.lng + 4000 / 111320 / Math.cos(40 * Math.PI / 180)]);
  await up(page, 5, 60);
  await page.keyboard.down('Control');
  await pull(page, { x: 420, y: 330 }, { x: 553, y: 330 });
  await page.keyboard.up('Control');
  await pull(page, { x: 420, y: 330 }, { x: 440, y: 330 });
  await settled(page);
}
test('a view turned to face a mountainside is the view it opens with, and flat it has the zoom that was chosen', async ({ page }) => {
  await facing(page);
  const there = await Promise.all(SPOTS.map(p => place(page, p)));
  const saved = await page.evaluate(() => JSON.parse(JSON.stringify(MB.serializeProject())));
  expect(saved.view.zoom).toBeCloseTo(14, 9);
  expect(saved.view.groundZoom - 14, 'nearer by').toBeGreaterThan(2.3);
  const open = async groundZoom => {
    await page.evaluate(() => { MB.newProject(); MB.test.setCamera(0, 0); MB.test.setView(41, -99, 9); });
    await gone(page);
    await page.evaluate(p => MB.loadProject(p), Object.assign({}, saved, { view: Object.assign({}, saved.view, { groundZoom }) }));
    await settled(page);
  };
  const flat = async () => {
    await page.evaluate(() => MB.test.tiltTo(0));
    await page.waitForFunction(() => !MB.test.camera().pitch);
    await still(page);
    return page.evaluate(() => MB.test.view().zoom);
  };
  await open(saved.view.groundZoom);
  expect(await page.evaluate(() => MB.test.view().zoom)).toBeCloseTo(saved.view.groundZoom, 5);
  for (const [i, ll] of there.entries()) expect(off(await point(page, ll), SPOTS[i]), 'spot ' + i).toBeLessThan(2);
  expect(await flat()).toBeCloseTo(14, 9);
  // a value that was damaged is made good by a flat map
  for (const wrong of [1, 19]) {
    await open(wrong);
    expect(await flat(), 'opened with ' + wrong).toBeCloseTo(14, 9);
    expect(await page.evaluate(() => MB.serializeProject().view.zoom)).toBeCloseTo(14, 9);
  }
});

test('switched off while tilted, the ground sinks and the camera goes down with it evenly', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const steps = await page.evaluate(async () => {
    const out = [], now = () => ({ share: MB.test.ground().share, up: MB.test.eye().up, middle: MB.test.ground().middle });
    out.push(now());
    MB.terrain.setThreeD(false);
    while (MB.test.ground().up && out.length < 300) { await new Promise(r => requestAnimationFrame(r)); out.push(now()); }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); out.push(now());
    return out;
  });
  const height = steps[0].middle;
  expect(steps.length, 'over some frames').toBeGreaterThan(4);
  for (let i = 1; i < steps.length; i++) expect(steps[i].share, 'step ' + i).toBeLessThanOrEqual(steps[i - 1].share);
  expect(steps[steps.length - 1]).toMatchObject({ share: 0, middle: 0 });
  expect(steps[0].up - steps[steps.length - 1].up, 'by the height of the middle').toBeCloseTo(height, 0);
  expect(await ground(page)).toMatchObject({ engine: false, sources: 0 });
});

// The picture goes by as much as on a flat map, and never the other way.
test('before a mountainside a double click, the keys and the buttons zoom from where the camera is, and a move not at all', async ({ page }) => {
  await facing(page);
  const zooms = () => page.evaluate(() => [MB.test.view().zoom, MB.chosenZoom()]), p = await at(page, { x: 440, y: 350 });
  const press = act => () => page.locator('[data-mb-act="' + act + '"]').click(), key = (k, n) => async () => { for (let i = 0; i < (n || 1); i++) { await page.keyboard.press(k); await page.waitForTimeout(90); } };
  for (const [what, go, by] of [['an arrow key', key('ArrowUp'), 0], ['three of them quickly', key('ArrowLeft', 3), 0], ['a turn by key', key('Shift+ArrowLeft'), 0],
    ['a double click', () => page.mouse.dblclick(p.x, p.y), 1], ['the - button', press('zoom-out'), -1], ['the + key', key('Equal'), 1], ['the - key', key('Minus'), -1], ['the + button', press('zoom-in'), 1]]) {
    const [camera, chosen] = await zooms(), was = JSON.stringify(await page.evaluate(() => [MB.test.view(), MB.test.camera()]));
    expect(camera - chosen, 'nearer').toBeGreaterThan(2.3);
    await go();
    await page.waitForTimeout(100);
    const [halfway] = await zooms();
    await still(page);
    await settled(page);
    const [nearer, now] = await zooms();
    expect(JSON.stringify(await page.evaluate(() => [MB.test.view(), MB.test.camera()])), what + ' does something').not.toBe(was);
    expect(now, what).toBeCloseTo(chosen + by, 5);
    expect(nearer - camera, what + ', the picture').toBeCloseTo(by, 5);
    if (by) expect((halfway - camera) * by, what + ', on the way').toBeGreaterThan(0); else expect(halfway).toBeCloseTo(camera, 5);
  }
});

// (which quarter of a zoom the glide ends at goes by how fast the fingers were: here by how fast the machine is)
test('two fingers let go in motion before a mountainside: the glide goes on from the chosen zoom, onward and to a quarter', async ({ page }) => {
  await facing(page);
  const p = await at(page, { x: 440, y: 350 }), cdp = await page.context().newCDPSession(page);
  const touch = (type, half) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [-half, half].map((d, id) => ({ x: p.x + d, y: p.y, id })) });
  for (const [from, to] of [[110, 70], [60, 100]]) {
    const way = Math.sign(to - from), before = await page.evaluate(() => MB.chosenZoom());
    await touch('touchStart', from);
    for (let i = 1; i <= 8; i++) { await touch('touchMove', from + (to - from) * i / 8); await page.waitForTimeout(16); }
    await page.evaluate(() => { const seen = window.seen = [], look = () => { seen.push(MB.chosenZoom()); if (seen.length < 2000 && !window.enough) requestAnimationFrame(look); }; window.enough = false; look(); });
    await touch('touchEnd');
    await page.waitForTimeout(100);
    await settled(page);
    const seen = await page.evaluate(() => { window.enough = true; return window.seen; }), end = await page.evaluate(() => MB.chosenZoom());
    expect((end - before) * way, 'zoomed').toBeGreaterThan(0.25);
    expect(Math.abs(end - before), 'and not by what the hills add').toBeLessThan(1.6);
    expect(end * 4 % 1, 'a quarter: ' + end).toBe(0);
    for (let i = 1; i < seen.length; i++) expect((seen[i] - seen[i - 1]) * way, 'onward, at ' + i + ' of ' + seen.length).toBeGreaterThan(-1e-5);
  }
});

/* What the hills add to the zoom is never counted as chosen: zoomed by hand after a drag over them, the map has the zoom
 * it would have without them, on the screen as soon as it is flat again and in what is saved. */
const BY_HAND = {
  'the wheel out': async (page, p) => { await page.mouse.move(p.x, p.y); for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, 120); await page.waitForTimeout(40); } },
  'the wheel in, a notch at a time': async (page, p) => { await page.mouse.move(p.x, p.y); for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(700); } },
  'a double click': async (page, p) => { await page.mouse.dblclick(p.x, p.y); },
  'a double tap': async (page, p) => {
    const cdp = await page.context().newCDPSession(page);
    for (let i = 0; i < 2; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 0 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(80);
    }
    await cdp.detach();
  },
  'two fingers': async (page, p) => {
    const cdp = await page.context().newCDPSession(page), touch = (type, half) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [-half, half].map((d, id) => ({ x: p.x + d, y: p.y, id })) });
    await touch('touchStart', 60);
    for (let half = 62; half <= 100; half += 2) { await touch('touchMove', half); await page.waitForTimeout(20); }
    await page.waitForTimeout(300); // (held still: no glide)
    await touch('touchEnd');
    await cdp.detach();
  },
  // (the map has the keyboard since the drags)
  'the + key': async page => { await page.keyboard.press('Equal'); },
  'the arrow keys (moved, not zoomed)': async page => { await page.keyboard.press('ArrowUp'); },
  'three arrow keys quickly': async page => { for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowUp'); await page.waitForTimeout(90); } },
  'the + button': async page => { await page.locator('[data-mb-act="zoom-in"]').click(); }
};
for (const [what, zoom] of Object.entries(BY_HAND)) {
  test('after drags over hills, zoomed by ' + what + ': counted from the zoom that was chosen', async ({ page }) => {
    await hills(page, () => hillPng(512, 3000, 12));
    const chosen = () => page.evaluate(() => MB.serializeProject().view.zoom), seen = [];
    for (const threeD of [false, true]) {
      await page.evaluate(on => { MB.terrain.setThreeD(on); MB.test.setCamera(0, 0); MB.test.setView(40.03, -100.05, 15.25); }, threeD);
      await camera(page, 0, 50);
      await still(page);
      if (threeD) await settled(page);
      for (const to of [{ x: 520, y: 460 }, { x: 330, y: 400 }]) { await pull(page, { x: 420, y: 330 }, to); await still(page); }
      if (threeD) { await settled(page); expect(Math.abs(await page.evaluate(() => MB.test.view().zoom) - 15.25), 'the hills change it').toBeGreaterThan(0.13); }
      expect(await chosen()).toBe(15.25);
      const list = [];
      for (let i = 0; i < 2; i++) {
        const was = JSON.stringify(await page.evaluate(() => MB.test.view()));
        await zoom(page, await at(page, { x: 440, y: 350 }));
        await page.waitForTimeout(500);
        await still(page);
        expect(JSON.stringify(await page.evaluate(() => MB.test.view())), 'it does something').not.toBe(was);
        if (threeD) await settled(page);
        list.push(await chosen());
      }
      await page.evaluate(() => MB.test.tiltTo(0));
      await page.waitForFunction(() => !MB.test.camera().pitch);
      await still(page);
      list.push(await page.evaluate(() => MB.test.view().zoom));
      seen.push(list);
    }
    for (const [i, z] of seen[0].entries()) expect(seen[1][i], 'as without the hills, ' + i + ' of ' + seen.join(' and ')).toBeCloseTo(z, 5);
  });
}

test('a graphics context lost in the middle of a wheel zoom over hills changes neither the zoom nor what they add', async ({ page }) => {
  await hills(page, () => hillPng(512, 3000, 12));
  await page.evaluate(() => MB.test.setView(40.03, -100.05, 15.25));
  await up(page, 0, 50);
  for (const to of [{ x: 520, y: 460 }, { x: 330, y: 400 }]) { await pull(page, { x: 420, y: 330 }, to); await settled(page); }
  const zooms = () => page.evaluate(() => [MB.test.view().zoom, MB.chosenZoom()]), before = await zooms(), p = await at(page, { x: 440, y: 350 });
  await page.mouse.move(p.x, p.y);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(50); }
  const lost = await page.evaluate(async () => { let was; await MB.test.withoutGraphics(() => { was = [MB.test.view().zoom, MB.chosenZoom()]; }); return was; });
  await settled(page);
  const after = await zooms();
  expect(lost[1], 'on its way').toBeGreaterThan(15.3);
  expect(lost[0] - lost[1], 'the hills have their share').toBeCloseTo(before[0] - before[1], 5);
  expect(after[0]).toBeCloseTo(lost[0], 5);
  expect(after[1]).toBeCloseTo(lost[1], 5);
  await page.evaluate(() => MB.test.tiltTo(0));
  await page.waitForFunction(() => !MB.test.camera().pitch);
  await still(page);
  expect((await zooms())[0]).toBeCloseTo(lost[1], 5);
});

test('drags over hills leave the flat map the whole zoom it had', async ({ page }) => {
  await hills(page);
  await page.evaluate(() => MB.test.setView(40.03, -100.05, 12));
  await up(page, 0, 50);
  const zoom = () => page.evaluate(() => MB.test.view().zoom), from = (await ground(page)).middle;
  for (const to of [{ x: 520, y: 460 }, { x: 330, y: 400 }]) { await pull(page, { x: 420, y: 330 }, to); await settled(page); }
  expect(Math.abs((await ground(page)).middle - from), 'the middle is higher or lower than it was').toBeGreaterThan(50);
  expect(Math.abs(await zoom() - 12), 'the camera stayed at its height').toBeGreaterThan(0.001);
  await page.evaluate(() => MB.test.tiltTo(0));
  await page.waitForFunction(() => !MB.test.camera().pitch);
  await still(page);
  expect(await zoom()).toBe(12);
});

test('coming off the ground a drag and a flight right after go where they go on a flat map', async ({ page }) => {
  for (const body of [HILLS, DEAD_SEA]) {
    await hills(page, body);
    await up(page, 0, 45);
    await page.evaluate(() => MB.test.tiltTo(0));
    await page.waitForFunction(() => !MB.test.camera().pitch);
    await still(page);
    expect(await ground(page)).toMatchObject({ up: false, middle: 0, held: false });
    const held = await place(page, { x: 400, y: 300 });
    await drag(page, { x: 400, y: 300 }, { x: 520, y: 380 });
    await still(page);
    const now = await point(page, held);
    // (a map let go of may glide on, in the direction it was going)
    expect(now.x, 'the place went with the pointer').toBeGreaterThan(518);
    expect(now.y).toBeGreaterThan(378);
    await page.evaluate(() => MB.test.glideTo(40.1, -100.2, 13));
    await still(page);
    const v = await page.evaluate(() => MB.test.view());
    expect([v.lat.toFixed(4), v.lng.toFixed(4), v.zoom]).toEqual(['40.1000', '-100.2000', 13]);
  }
});

test('a drag on standing ground ends with the middle free again, and the ground still up', async ({ page }) => {
  await hills(page);
  await up(page, 20, 50);
  await drag(page, { x: 420, y: 330 }, { x: 520, y: 400 });
  await settled(page);
  expect(await ground(page)).toMatchObject({ up: true, held: false });
  expect(await page.evaluate(() => MB.test.thereAndBack())).toBeLessThan(0.5);
});

test('shapes, pins and texts lie on the ground: each is clicked where the eye sees it', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const spots = await Promise.all([{ x: 300, y: 300 }, { x: 460, y: 300 }, { x: 460, y: 400 }, { x: 300, y: 400 }, { x: 560, y: 260 }, { x: 640, y: 420 }, { x: 560, y: 470 }].map(p => place(page, p)));
  const ll = spots.map(p => [p.lat, p.lng]);
  await add(page, [
    { id: 'area', type: 'polygon', latlngs: [ll.slice(0, 4)] },
    { id: 'line', type: 'line', latlngs: [ll[4], ll[5]] },
    { id: 'pin', type: 'marker', latlng: ll[6] }
  ]);
  await still(page);
  await click(page, { x: 380, y: 350 });
  await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id)).toBe('area');
  await click(page, { x: 720, y: 200 });
  await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id)).toBe(null);
  // halfway along the line as the map has it, which on a slope is not halfway on the screen
  const half = await point(page, { lat: (spots[4].lat + spots[5].lat) / 2, lng: (spots[4].lng + spots[5].lng) / 2 });
  await click(page, half);
  await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id)).toBe('line');
  await click(page, { x: 560, y: 458 });
  await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id), 'the pin stands with its foot on its place').toBe('pin');
});

test('what is drawn lands under the pointer, and a corner dragged goes where it is let go', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const want = [{ x: 300, y: 280 }, { x: 480, y: 300 }, { x: 420, y: 420 }], places = [];
  for (const p of want) places.push(await place(page, p));
  await page.evaluate(() => MB.tools.set('polygon'));
  for (const p of want) await click(page, p);
  await click(page, want[0]);
  await expect.poll(async () => (await features(page)).length).toBe(1);
  const made = (await features(page))[0], ring = await page.evaluate(id => MB.test.ring(id), made.id);
  expect(ring.length).toBe(3);
  for (let i = 0; i < 3; i++) expect(off(await point(page, ring[i]), want[i]), 'corner ' + i).toBeLessThan(1.5);

  await page.evaluate(() => MB.tools.set('select'));
  await click(page, { x: 400, y: 330 });
  await expect.poll(() => page.evaluate(() => MB.selected && MB.selected.mb.id)).toBe(made.id);
  await still(page);
  await drag(page, want[1], { x: 540, y: 340 });
  const after = await page.evaluate(id => MB.test.ring(id), made.id);
  const moved = await Promise.all(after.map(p => point(page, p)));
  expect(Math.min(...moved.map(p => off(p, { x: 540, y: 340 }))), 'a corner is where it was let go').toBeLessThan(3);
  expect(off(moved[0], want[0]), 'the others stayed').toBeLessThan(1.5);
});

test('a shape moved goes by the ground under the pointer, keeping its size and its form', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  const ring = await Promise.all([{ x: 320, y: 300 }, { x: 460, y: 300 }, { x: 460, y: 400 }].map(p => place(page, p)));
  await add(page, [{ id: 'area', type: 'polygon', latlngs: [ring.map(p => [p.lat, p.lng])] }]);
  await click(page, { x: 430, y: 330 });
  await page.evaluate(() => MB.tools.set('move'));
  const from = { x: 430, y: 330 }, to = { x: 520, y: 400 }, a = await place(page, from), b = await place(page, to);
  await drag(page, from, to);
  await still(page);
  const now = await page.evaluate(() => MB.test.ring('area')), size = l => Math.abs(l[1].lng - l[0].lng);
  now.forEach((p, i) => {
    expect(p.lng - ring[i].lng, 'corner ' + i).toBeCloseTo(b.lng - a.lng, 3);
    expect(p.lat - ring[i].lat, 'corner ' + i).toBeCloseTo(b.lat - a.lat, 3);
  });
  expect(size(now)).toBeCloseTo(size(ring), 5);
});

test('what lies behind a hill is not caught through it', async ({ page }) => {
  await hills(page, z => hillPng(512, 3000, z)); // (steep enough to hide something from an eye 30 degrees above the horizon)
  await up(page, 0, 60);
  // the hill in the middle of a tile of level 12, looked at from the south: its far side is out of sight
  const n = 4096, x = Math.floor((-100 + 180) / 360 * n), y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + 40 * Math.PI / 360)) / Math.PI) / 2 * n);
  const lat = v => 360 / Math.PI * Math.atan(Math.exp((1 - 2 * v / n) * Math.PI)) - 90, lng = (x + 0.5) / n * 360 - 180;
  await page.evaluate(([la, ln]) => { MB.test.setView(la, ln, 13); }, [lat(y + 0.5), lng]);
  await settled(page);
  const seen = await page.evaluate(([list, ln]) => list.map(la => MB.test.inSight(la, ln)), [[lat(y + 0.7), lat(y + 0.25)], lng]);
  expect(seen, 'the near side is in sight, the far side is not').toEqual([true, false]);
  await add(page, [
    { id: 'near', type: 'line', latlngs: [[lat(y + 0.7), lng - 0.01], [lat(y + 0.7), lng + 0.01]] },
    { id: 'far', type: 'line', latlngs: [[lat(y + 0.25), lng - 0.01], [lat(y + 0.25), lng + 0.01]] },
    { id: 'pin', type: 'marker', latlng: [lat(y + 0.25), lng + 0.002] },
    { id: 'text', type: 'text', text: 'Behind', latlng: [lat(y + 0.25), lng - 0.004] },
    { id: 'front', type: 'marker', latlng: [lat(y + 0.72), lng + 0.004] },
    { id: 'behind', type: 'polygon', latlngs: [[[lat(y + 0.2), lng - 0.01], [lat(y + 0.2), lng + 0.01], [lat(y + 0.3), lng + 0.01], [lat(y + 0.3), lng - 0.01]]] }
  ]);
  await still(page);
  const pick = async la => { const p = await point(page, { lat: la, lng }); return page.evaluate(q => MB.test.pickAt(q.x, q.y), p); };
  expect(await pick(lat(y + 0.7))).toBe('near');
  expect(await pick(lat(y + 0.25))).toBe(null);
  // what is drawn on the page shows through, but faintly, and is whole again once nothing is in front of it
  const faint = () => page.evaluate(() => ['pin', 'text', 'front'].map(id => MB.test.faint(id)));
  await expect.poll(faint).toEqual([0.25, 0.25, 1]);
  await camera(page, 180, 60);
  await expect.poll(faint, 'from the other side').toEqual([1, 1, 0.25]);
  await camera(page, 0, 60);
  await expect.poll(faint).toEqual([0.25, 0.25, 1]);
  await page.evaluate(() => MB.terrain.setThreeD(false));
  await expect.poll(faint, 'on flat ground').toEqual([1, 1, 1]);
});

test('with no base map to draw the hills are no glass: a line behind one is not seen through it', async ({ page }) => {
  await hills(page, z => hillPng(512, 3000, z));
  await page.route(/openstreetmap|arcgisonline|carto|tiles\.test/, r => r.abort());
  await page.evaluate(() => MB.setBasemap('osm'));
  await up(page, 0, 60);
  const n = 4096, x = Math.floor(80 / 360 * n), y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + 40 * Math.PI / 360)) / Math.PI) / 2 * n);
  const lat = v => 360 / Math.PI * Math.atan(Math.exp((1 - 2 * v / n) * Math.PI)) - 90, lng = (x + 0.5) / n * 360 - 180;
  await page.evaluate(([la, ln]) => MB.test.setView(la, ln, 13), [lat(y - 0.12), lng]);
  await settled(page);
  // (in the valley right behind the hill, which is drawn after it)
  const behind = await page.evaluate(([list, ln]) => list.filter(la => !MB.test.inSight(la, ln)), [[0.01, 0.03, 0.05].map(k => lat(y + k)), lng]);
  expect(behind.length).toBeGreaterThan(0);
  const line = (id, la) => ({ id, type: 'line', latlngs: [[la, lng - 0.008], [la, lng + 0.008]] });
  await page.evaluate(([list]) => list.forEach(f => MB.restoreFeature(Object.assign({ layerId: MB.activeLayer().id, style: Object.assign({}, MB.currentStyle, { color: '#ff0000', weight: 6, opacity: 1 }) }, f))), [[line('near', lat(y + 0.7)), ...behind.map((la, i) => line('far' + i, la))]]);
  await still(page);
  await page.waitForTimeout(300);
  const red = async la => {
    const p = await point(page, { lat: la, lng }), a = await at(page, p);
    const shot = (await page.screenshot({ clip: { x: a.x - 20, y: a.y - 20, width: 40, height: 40 } })).toString('base64');
    return page.evaluate(async b64 => {
      const b = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()), c = new OffscreenCanvas(b.width, b.height).getContext('2d');
      c.drawImage(b, 0, 0);
      const d = c.getImageData(0, 0, b.width, b.height).data;
      let k = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 1] + 60) k++;
      return k;
    }, shot);
  };
  expect(await red(lat(y + 0.7)), 'the one in front of it').toBeGreaterThan(50);
  for (const la of behind) expect(await red(la), 'one behind it').toBe(0);
  expect(await page.evaluate(() => MB.test.baseMapUnderneath())).toBe(true);
});

test('a pin put behind a hill of a map that stands still is faint, and whole while it is selected', async ({ page }) => {
  await hills(page, z => hillPng(512, 3000, z));
  await up(page, 0, 60);
  const n = 4096, x = Math.floor(80 / 360 * n), y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + 40 * Math.PI / 360)) / Math.PI) / 2 * n);
  const lat = v => 360 / Math.PI * Math.atan(Math.exp((1 - 2 * v / n) * Math.PI)) - 90, lng = (x + 0.5) / n * 360 - 180;
  await page.evaluate(([la, ln]) => MB.test.setView(la, ln, 13), [lat(y + 0.5), lng]);
  await settled(page);
  await page.waitForTimeout(400);
  await add(page, [{ id: 'pin', type: 'marker', latlng: [lat(y + 0.25), lng] }, { id: 'front', type: 'marker', latlng: [lat(y + 0.72), lng] }]);
  const faint = () => page.evaluate(() => ['pin', 'front'].map(id => MB.test.faint(id)));
  await expect.poll(faint).toEqual([0.25, 1]);
  await page.locator('#layerScroll .obj-item[data-fid="pin"]').click();
  await expect.poll(faint, 'chosen from the list').toEqual([1, 1]);
  await page.evaluate(() => MB.deselect());
  await expect.poll(faint).toEqual([0.25, 1]);
});

test('with the ground gone the flat map is the picture and the places it was before', async ({ page }) => {
  const shot = async () => {
    await still(page);
    await page.waitForFunction(() => MB.test.baseMapIn());
    const a = await at(page, { x: 250, y: 200 });
    let last = '';
    for (;;) { const now = (await page.screenshot({ clip: { x: a.x, y: a.y, width: 400, height: 300 } })).toString('base64'); if (now === last) return now; last = now; await page.waitForTimeout(150); }
  };
  const read = () => page.evaluate(() => [[250, 200], [401.5, 333.25], [700, 500]].map(p => { const q = MB.test.toLatLng(p[0], p[1]), r = MB.test.toPoint(q.lat, q.lng); return [q.lat, q.lng, r.x, r.y]; }));
  await hills(page);
  await add(page, [{ id: 'area', type: 'polygon', latlngs: [[[40.01, -100.03], [40.01, -99.99], [39.99, -99.99]]] }]);
  const picture = await shot(), numbers = await read();
  await up(page, 0, 50);
  await camera(page, 0, 0);
  expect(await shot()).toBe(picture);
  expect(await read(), 'to the last bit').toEqual(numbers);
});

test('the graphics context lost while the ground stands: it is as wanted when it is back', async ({ page }) => {
  await hills(page);
  await up(page, 0, 50);
  await page.evaluate(() => MB.test.withoutGraphics(() => {}));
  await settled(page);
  expect(await ground(page)).toMatchObject({ up: true, sources: 1 });
  expect(await page.evaluate(() => MB.test.thereAndBack())).toBeLessThan(0.5);
  await page.evaluate(() => MB.test.withoutGraphics(() => MB.terrain.setThreeD(false)));
  await still(page);
  expect(await ground(page)).toMatchObject({ up: false, engine: false, sources: 0 });
});

test('relief and 3D share their tiles: one switched off leaves the other whole', async ({ page }) => {
  await hills(page);
  await page.evaluate(() => MB.terrain.setRelief(true));
  await up(page, 0, 50);
  await page.evaluate(() => MB.terrain.setRelief(false));
  await settled(page);
  expect((await ground(page)).high).toBeGreaterThan(500);
  await page.evaluate(() => { MB.terrain.setRelief(true); MB.terrain.setThreeD(false); });
  await gone(page);
  await page.waitForFunction(() => MB.test.ground().whole);
  expect(await page.evaluate(() => MB.test.relief())).toMatchObject({ layers: 1, sources: 1 });
});
