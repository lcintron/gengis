// Exporting the map in a real browser: the picture the app writes is read back pixel by pixel - the size it declares
// in its own header, a shape's own fill where that shape is, nothing but the map where the zoom buttons were, twice
// the pixels at 2x; a JPEG that is a JPEG and a PDF that is a PDF, carrying the map at the size it was drawn, on the
// paper and in the orientation chosen and inside its margins; the base map's credits drawn into the corner; and a
// selection that is left out of the picture and is still there afterwards. (Run with: npm run e2e)
//
// Nothing here is ever saved to disk. The export is kept real to its last step and only the saving is stopped: the
// app hands the browser an anchor carrying a download attribute (js/util.js, MB.download), so that one click does
// nothing while a case runs and the file it was about to write is read in the page instead. A browser writes a
// download into the person's own Downloads folder - with a downloads path of its own too - and a test suite has no
// business leaving anything there. (tests/e2e/elevation.spec.js stops the same click for the same reason.)
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start, addFeature, click, drag, still, selected, TILE_PNG } = require('./support/app');
const { flatPng } = require('./support/ramp');

guard(test);

// A shape whose fill cannot be mistaken for anything else on the map: a solid magenta fill, drawn with a yellow
// outline, so a pixel read from its edge instead of its middle says so. (Neither is the color of the tiles these
// specs are answered with, which is what the map itself shows here.)
const FILL = { r: 255, g: 0, b: 255 };
const SHAPE = { type: 'polygon', points: [{ x: 300, y: 250 }, { x: 620, y: 250 }, { x: 620, y: 470 }, { x: 300, y: 470 }],
  style: { color: '#ffff00', weight: 3, opacity: 1, fill: true, fillColor: '#ff00ff', fillOpacity: 1, fillPattern: 'solid' } };
// A patch of map with nothing of the app's own on it: left of the shape, above the credit line, clear of the logo.
const BARE = { x: 100, y: 600 };
// And what the base map itself looks like there: the tile these specs are answered with is green at half opacity
// (tests/e2e/support/app.js), drawn over #map's own background #0f1218 (css/app.css), which is
// (0, 255, 0) / 2 + (15, 18, 24) / 2. A picture with no base map in it shows the background alone, so this is the
// pixel that says the tiles made it into the export.
const MAP_TILE = { r: 8, g: 136, b: 12 };

const size = page => page.evaluate(() => MB.test.size());
const center = (page, id) => page.evaluate(i => MB.test.center(i), id);
const credits = page => page.locator('[data-mb="credits"]');

// The file the app was about to save, caught in the page: its name and the blob itself, so the real bytes can still
// be read. Restored by letSaveAgain() in a finally - nothing outside one case may have a stubbed click.
async function catchSaves(page) {
  await page.evaluate(() => {
    window.savedFiles = [];
    const made = URL.createObjectURL.bind(URL);
    let last = null;
    window.URL.createObjectURL = blob => { last = blob; return made(blob); };
    const anchor = HTMLAnchorElement.prototype, clicked = anchor.click;
    anchor.click = function () {
      if (this.hasAttribute('download')) { window.savedFiles.push({ name: this.getAttribute('download'), blob: last }); return undefined; }
      return clicked.apply(this, arguments);
    };
    window.letSaveAgain = () => { anchor.click = clicked; window.URL.createObjectURL = made; };
  });
}
const letSaveAgain = page => page.evaluate(() => window.letSaveAgain && window.letSaveAgain());

// The export dialog from the project menu, with a format and a resolution chosen (the fields are drawn again after
// each choice, so the format is chosen first and anything else after this).
async function openExport(page, format, scale) {
  await page.locator('#moreBtn').click();
  await page.locator('#moreMenu [data-act="export"]').click();
  await expect(page.locator('#exportDialog')).toBeVisible();
  await page.locator(`#exportDialog [data-k="format"][data-v="${format}"]`).click();
  await page.locator(`#exportDialog [data-k="scale"][data-v="${scale}"]`).click();
}

// The file written: the index of the one the app handed over to be saved. The dialog is left closed, so a case can
// export again.
async function runExport(page) {
  const before = await page.evaluate(() => window.savedFiles.length);
  await page.locator('#exportDialog [data-act="export"]').click();
  // The file handed over is what says this export is done - not the toast, which may still be the one before it.
  await page.waitForFunction(n => window.savedFiles.length > n, before);
  await expect(page.locator('#mb-toast.show'), 'and the export says what it wrote').toContainText('Exported ');
  const saved = await page.evaluate(() => window.savedFiles.map(s => s.name));
  expect(saved.length, 'exactly one file was handed over to be saved').toBe(before + 1);
  await page.locator('#exportDialog [data-act="close"]').first().click();
  await expect(page.locator('#exportDialog')).toBeHidden();
  return { at: saved.length - 1, name: saved[saved.length - 1] };
}
async function exportMap(page, format, scale) {
  await openExport(page, format, scale);
  return runExport(page);
}

// A stretch of one of those files, by byte: the first bytes, the last ones, or any range of them. (The files run to
// hundreds of kilobytes, so only the parts a case reads are brought out of the page.)
const bytesOf = (page, at, from, to) => page.evaluate(([i, a, b]) =>
  window.savedFiles[i].blob.slice(a, b).arrayBuffer().then(r => Array.from(new Uint8Array(r))), [at, from, to]);
const headOf = (page, at, n) => bytesOf(page, at, 0, n);
const tailOf = (page, at, n) => page.evaluate(([i, len]) =>
  window.savedFiles[i].blob.slice(-len).arrayBuffer().then(b => Array.from(new Uint8Array(b))), [at, n]);
const asText = bytes => Buffer.from(bytes).toString('latin1');

// What a PNG says about itself in its first chunk: the signature, the chunk's name and the size in it. Written out
// here from the PNG format (8 signature bytes, then a chunk of length + name + 13 bytes of header, big-endian), with
// none of the app's code in it.
function pngHeader(bytes) {
  const be = i => bytes[i] * 16777216 + bytes[i + 1] * 65536 + bytes[i + 2] * 256 + bytes[i + 3];
  return {
    signature: bytes.slice(0, 8).join(' '),
    chunk: String.fromCharCode.apply(null, bytes.slice(12, 16)),
    w: be(16), h: be(20)
  };
}
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10].join(' ');

// The picture decoded in the page, and the pixels at the points asked about ({x, y} in the picture's own pixels).
const pixelsOf = (page, at, points) => page.evaluate(async ([i, pts]) => {
  const bitmap = await createImageBitmap(window.savedFiles[i].blob);
  const el = document.createElement('canvas');
  el.width = bitmap.width; el.height = bitmap.height;
  const ctx = el.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  return pts.map(p => Array.from(ctx.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data));
}, [at, points]);

// A pixel named as a color, so a failure says which color was there.
const rgb = px => ({ r: px[0], g: px[1], b: px[2] });
const isColor = (px, want, tol) => Math.abs(px[0] - want.r) <= tol && Math.abs(px[1] - want.g) <= tol && Math.abs(px[2] - want.b) <= tol;

// Where the zoom buttons sit, in the map's own pixels: the corner a picture must show the map through, because the
// map's controls are no part of it.
async function zoomButtonPoint(page) {
  const map = await page.locator('#map').boundingBox();
  const btn = await page.locator('[data-mb-act="zoom-in"]').boundingBox();
  expect(btn, 'the zoom buttons are on the map').not.toBeNull();
  return { x: btn.x + btn.width / 2 - map.x, y: btn.y + btn.height / 2 - map.y };
}

test('a PNG at 1x is the size of the map, with the shape\'s own fill on it and the map behind the zoom buttons', async ({ page }) => {
  await start(page, { tiles: true });
  const id = await addFeature(page, SHAPE);
  const sz = await size(page);
  const middle = await center(page, id);
  const corner = await zoomButtonPoint(page);
  await catchSaves(page);
  try {
    const file = await exportMap(page, 'png', 1);
    expect(file.name, 'a PNG').toMatch(/\.png$/);

    const head = pngHeader(await headOf(page, file.at, 24));
    expect(head.signature, 'the file really is a PNG').toBe(PNG_SIGNATURE);
    expect(head.chunk, 'and its first chunk is the header').toBe('IHDR');
    expect({ w: head.w, h: head.h }, 'the picture is the size of the map').toEqual({ w: sz.x, h: sz.y });

    const [fill, controls, bare] = await pixelsOf(page, file.at, [middle, corner, BARE]);
    expect(isColor(fill, FILL, 6), `the middle of the shape is its own fill, not ${JSON.stringify(rgb(fill))}`).toBe(true);
    // The base map is in the picture: a patch of bare map is the tile's own color over the map's background, which
    // the background alone is not (a picture drawn without its tiles would be the background everywhere).
    expect(isColor(bare, MAP_TILE, 4), `the base map is in the picture: ${JSON.stringify(rgb(bare))} where the tiles make ${JSON.stringify(MAP_TILE)}`).toBe(true);
    // The map's controls are no part of it, so where the zoom buttons sit there is nothing but that same map -
    // pixel for pixel what the patch of bare map shows (a button drawn in would be its own light color).
    expect(rgb(controls), 'the map, not its controls, where the zoom buttons are').toEqual(rgb(bare));
  } finally { await letSaveAgain(page); }
});

// A pan is taken by the box the pins are in, not by each pin (js/mapkit/html.js), and the picture is made from a copy
// of the page: a pin has to be in it where the map has been dragged to. A drag leaves the map between two pixels, so
// both sides are read finer than one: the place from the engine's own projection (MB.test.center is on whole
// pixels), and the pin as the middle of its ink, each pixel counted for as much of the pin as is in it - a pixel on
// its edge that counts whole or not at all moves the middle by a good part of a pixel.
for (const scale of [1, 2]) {
  test(`after a pan a pin is in the picture where it is on the map, at ${scale}x`, async ({ page }) => {
    await start(page, { tiles: true });
    const id = await addFeature(page, { type: 'marker', at: { x: 420, y: 300 }, style: { color: '#ff00ff', fillColor: '#ff00ff' } });
    await catchSaves(page);
    // Where the middle of the ink is in the picture, seen from the pin's place, in pixels of the map.
    const inkFrom = async at => {
      const ink = await page.evaluate(async ([i, k]) => {
        const bitmap = await createImageBitmap(window.savedFiles[i].blob);
        const el = document.createElement('canvas');
        el.width = bitmap.width; el.height = bitmap.height;
        const ctx = el.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, 0, 0);
        const px = ctx.getImageData(0, 0, el.width, el.height).data;
        let sum = 0, x = 0, y = 0;
        for (let p = 0; p < px.length; p += 4) {
          const magenta = Math.min(px[p], px[p + 2]) - px[p + 1];   // none in white, in the shadow or in the green tiles
          if (magenta <= 0) continue;
          sum += magenta;
          x += magenta * ((p / 4) % el.width + 0.5);
          y += magenta * (Math.floor(p / 4 / el.width) + 0.5);
        }
        return { much: sum / 255 / k / k, x: x / sum / k, y: y / sum / k };
      }, [at, scale]);
      const pin = await page.evaluate(i => { const ll = MB.test.ring(i)[0]; return MB.test.enginePoint(ll.lat, ll.lng); }, id);
      return { much: ink.much, x: ink.x - pin.x, y: ink.y - pin.y, pin };
    };
    try {
      const before = await inkFrom((await exportMap(page, 'png', scale)).at);
      expect(before.much, 'the pin is in the picture').toBeGreaterThan(50);
      expect(Math.abs(before.x), 'standing straight up from its place').toBeLessThanOrEqual(0.25);
      await drag(page, { x: 600, y: 450 }, { x: 687, y: 511 });
      await still(page);
      const after = await inkFrom((await exportMap(page, 'png', scale)).at);
      expect(Math.hypot(after.pin.x - before.pin.x, after.pin.y - before.pin.y), 'the map was dragged').toBeGreaterThan(80);
      expect(Math.hypot(after.x - before.x, after.y - before.y), 'and the pin stands on its place in the picture as before').toBeLessThanOrEqual(0.25);
    } finally { await letSaveAgain(page); }
  });
}

test('at 2x the picture is twice the map in each direction, and the shape is where it belongs in it', async ({ page }) => {
  await start(page, { tiles: true });
  const id = await addFeature(page, SHAPE);
  const sz = await size(page);
  const middle = await center(page, id);
  await catchSaves(page);
  try {
    const file = await exportMap(page, 'png', 2);
    const head = pngHeader(await headOf(page, file.at, 24));
    expect({ w: head.w, h: head.h }, 'every pixel of the map is two').toEqual({ w: sz.x * 2, h: sz.y * 2 });
    const [fill, bare] = await pixelsOf(page, file.at, [{ x: middle.x * 2, y: middle.y * 2 }, { x: BARE.x * 2, y: BARE.y * 2 }]);
    expect(isColor(fill, FILL, 6), `the middle of the shape, twice as far in (${JSON.stringify(rgb(fill))})`).toBe(true);
    expect(isColor(bare, MAP_TILE, 4), `and the base map with it (${JSON.stringify(rgb(bare))})`).toBe(true);
  } finally { await letSaveAgain(page); }
});

test('a PDF is a PDF, and carries the map as a picture of the map\'s own size', async ({ page }) => {
  await start(page, { tiles: true });
  await addFeature(page, SHAPE);
  const sz = await size(page);
  await catchSaves(page);
  try {
    const file = await exportMap(page, 'pdf', 1);
    expect(file.name, 'a PDF').toMatch(/\.pdf$/);
    // The head of the file, as a reader reads it: the version marker, then the objects. The picture inside is a
    // JPEG of the canvas, so its width and height are the map's own at 1x.
    const head = asText(await headOf(page, file.at, 1024));
    expect(head.slice(0, 8), 'it begins as a PDF does').toBe('%PDF-1.4');
    expect(head, 'with the map inside it, at the map\'s own size').toContain(`/Subtype /Image /Width ${sz.x} /Height ${sz.y}`);
    expect(head, 'drawn with the JPEG filter').toContain('/Filter /DCTDecode');

    // And it ends as a PDF does: the table of its objects, where the end of the file says it is, and the end marker.
    // A reader that cannot find those opens nothing at all.
    const tail = asText(await tailOf(page, file.at, 200));
    expect(tail.trimEnd().endsWith('%%EOF'), `it ends with the end marker (${JSON.stringify(tail.slice(-40))})`).toBe(true);
    const says = /startxref\s+(\d+)\s+%%EOF/.exec(tail);
    expect(says, 'and says where its table of objects is').not.toBeNull();
    const xrefAt = +says[1];
    expect(asText(await bytesOf(page, file.at, xrefAt, xrefAt + 4)), 'which is where the table really is').toBe('xref');

    // The picture itself: a JPEG, and as many bytes as the object says it is - a stream shorter or longer than its
    // own /Length is a file no reader will draw.
    const stream = /\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/.exec(head);
    expect(stream, 'the picture says how long it is').not.toBeNull();
    const at = stream.index + stream[0].length, length = +stream[1];
    expect(length, 'a picture of the whole map, not a token one').toBeGreaterThan(10000);
    expect((await bytesOf(page, file.at, at, at + 3)).join(' '), 'the picture inside begins as a JPEG does').toBe('255 216 255');
    expect(asText(await bytesOf(page, file.at, at + length, at + length + 10)), 'and is exactly as long as it says').toBe('\nendstream');
  } finally { await letSaveAgain(page); }
});

test('a JPEG is a JPEG, and a PDF takes the paper, the orientation and the margins it was given', async ({ page }) => {
  await start(page, { tiles: true });
  await addFeature(page, SHAPE);
  const sz = await size(page);
  await catchSaves(page);
  try {
    const jpeg = await exportMap(page, 'jpeg', 1);
    expect(jpeg.name, 'a JPEG is saved as one').toMatch(/\.jpg$/);
    expect((await headOf(page, jpeg.at, 3)).join(' '), 'and begins as a JPEG does').toBe([255, 216, 255].join(' '));

    // A4 upright with half-inch margins: the page is the paper, and the map lies inside the margins, in its own
    // shape. The numbers are the paper's own (595.28 x 841.89 points) and 36 points to the half inch.
    await openExport(page, 'pdf', 1);
    await page.locator('#exportPaper').selectOption('a4');
    await page.locator('#exportDialog [data-k="orient"][data-v="portrait"]').click();
    await page.locator('#exportDialog [data-k="margin"][data-v="normal"]').click();
    const upright = await runExport(page);
    expect(asText(await headOf(page, upright.at, 1024)), 'the page is A4, upright').toContain('/MediaBox [0 0 595.28 841.89]');
    // Where the map is drawn on it, from the page's own content stream: width, height and the corner it starts at.
    const drawn = /q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm/.exec(asText(await tailOf(page, upright.at, 800)));
    expect(drawn, 'the map is drawn on the page').not.toBeNull();
    const [w, h, x, y] = drawn.slice(1).map(Number);
    expect(x, 'inside the left margin').toBeGreaterThanOrEqual(35.9);
    expect(y, 'inside the bottom margin').toBeGreaterThanOrEqual(35.9);
    expect(x + w, 'inside the right margin').toBeLessThanOrEqual(595.28 - 35.9);
    expect(y + h, 'inside the top margin').toBeLessThanOrEqual(841.89 - 35.9);
    expect(w / h, 'and in the shape of the map').toBeCloseTo(sz.x / sz.y, 2);

    await openExport(page, 'pdf', 1);
    await page.locator('#exportDialog [data-k="orient"][data-v="landscape"]').click();
    const sideways = await runExport(page);
    expect(asText(await headOf(page, sideways.at, 1024)), 'the same paper, turned on its side').toContain('/MediaBox [0 0 841.89 595.28]');
  } finally { await letSaveAgain(page); }
});

test('the base map\'s credits are drawn into the corner of the picture', async ({ page }) => {
  await start(page, { tiles: true });
  const said = (await credits(page).textContent()).trim();
  expect(said, 'the base map credits someone on the map').not.toBe('');
  await catchSaves(page);
  // Every word the export draws onto the canvas, so what the picture carries can be named and not only seen.
  await page.evaluate(() => {
    window.drawnText = [];
    const proto = CanvasRenderingContext2D.prototype, was = proto.fillText;
    proto.fillText = function (text) { window.drawnText.push(String(text)); return was.apply(this, arguments); };
  });
  try {
    const file = await exportMap(page, 'png', 1);
    // The credit line is the only text the export writes onto the canvas itself. The control on the map writes a
    // comma between its sources and the picture a middle dot, so they are compared source by source.
    const drawn = await page.evaluate(() => window.drawnText);
    expect(drawn.length, 'the picture carries one line of text: the credits').toBe(1);
    expect(drawn[0].length, 'the whole line, not a word of it').toBeGreaterThan(20);
    for (const source of drawn[0].split(' · ')) {
      expect(said, `"${source}" is credited on the map as well as in the picture`).toContain(source);
    }

    // And they are really on the pixels: the band at the bottom right is drawn over the map, and the words in it are
    // light where everything around them is dark.
    const sz = await size(page);
    const light = await page.evaluate(async ([i, w, h]) => {
      const bitmap = await createImageBitmap(window.savedFiles[i].blob);
      const el = document.createElement('canvas');
      el.width = bitmap.width; el.height = bitmap.height;
      const ctx = el.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const band = ctx.getImageData(Math.round(w / 2), h - 15, Math.round(w / 2), 15).data; // the right half of the last 15 rows
      let n = 0;
      for (let p = 0; p < band.length; p += 4) if (band[p] > 150 && band[p + 1] > 150 && band[p + 2] > 150) n++;
      return n;
    }, [file.at, sz.x, sz.y]);
    expect(light, 'the words of the credit line are on the picture').toBeGreaterThan(20);
  } finally { await letSaveAgain(page); }
});

test('a selected shape is exported as it looks unselected, and is still selected afterwards', async ({ page }) => {
  await start(page, { tiles: true });
  const id = await addFeature(page, SHAPE);
  await catchSaves(page);
  try {
    const plain = await exportMap(page, 'png', 1); // nothing selected

    await click(page, { x: 460, y: 360 }); // a click inside the filled shape selects it
    const picked = await selected(page);
    expect(picked, 'the shape is selected').toMatchObject({ id, type: 'polygon' });

    const chosen = await exportMap(page, 'png', 1);
    expect(await selected(page), 'and it is still selected once the export is over').toEqual(picked);
    // Its handles are no part of the picture: not one pixel differs from the picture of the same map with nothing
    // selected (a vertex handle over the shape's own edge would show up here as a few hundred).
    const differing = await page.evaluate(async ([a, b]) => {
      const read = async i => {
        const bitmap = await createImageBitmap(window.savedFiles[i].blob);
        const el = document.createElement('canvas');
        el.width = bitmap.width; el.height = bitmap.height;
        const ctx = el.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const one = await read(a), two = await read(b);
      if (one.length !== two.length) return -1;
      let n = 0;
      for (let p = 0; p < one.length; p += 4) {
        if (one[p] !== two[p] || one[p + 1] !== two[p + 1] || one[p + 2] !== two[p + 2] || one[p + 3] !== two[p + 3]) n++;
      }
      return n;
    }, [plain.at, chosen.at]);
    expect(differing, 'the two pictures are the same picture').toBe(0);
  } finally { await letSaveAgain(page); }
});

// Above the screen's own density the picture must carry real detail, not four pixels where there was one: the base
// map is put on a level deeper for the length of the capture, so what goes into the picture is tiles that were
// really fetched at that level - the very tiles an offline download of the same view one level in would store.
test('at 2x the base map in the picture is a level deeper, and the map is as it was afterwards', async ({ page }) => {
  await start(page, { tiles: true });
  const asked = [];
  page.on('request', r => { if (!/^https?:\/\/localhost(:\d+)?\//.test(r.url())) asked.push(r.url()); });
  await page.evaluate(() => MB.setBasemap('osm'));
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await page.waitForFunction(() => !MB.test.moving());
  await expect.poll(() => asked.filter(u => /\/12\/\d+\/\d+\.png/.test(u)).length, 'the view\'s own tiles').toBeGreaterThan(3);

  const was = await page.evaluate(() => { const t = MB.test.tileCover(40.7128, -74.006); return { t, urls: MB.test.tileUrls(t.x, t.y) }; });
  expect(was.t.z, 'the map is drawing level 12').toBe(12);

  await catchSaves(page);
  try {
    const at = asked.length;
    await exportMap(page, 'png', 2);
    const during = asked.slice(at);
    expect(during.filter(u => /\/13\/\d+\/\d+\.png/.test(u)).length, 'a level deeper was fetched for the picture').toBeGreaterThan(3);
  } finally { await letSaveAgain(page); }

  // and the map the user is looking at is the one they were looking at
  const now = await page.evaluate(() => { const t = MB.test.tileCover(40.7128, -74.006); return { t, urls: MB.test.tileUrls(t.x, t.y) }; });
  expect(now, 'the map is back at its own level, asking for its own tiles').toEqual(was);
  expect(await page.evaluate(() => MB.state.basemap), 'and is still the base map it was').toBe('osm');
});

// A picture is never bigger than the device will draw: past the graphics driver's own limit the backing store is
// refused and the picture comes out blank, so a resolution that would ask for one is not offered at all.
test('the resolutions offered are the ones this device can really draw', async ({ page }) => {
  await start(page, { tiles: true });
  const can = await page.evaluate(() => ({ side: MB.test.maxPicture(), size: MB.test.size(), max: MB.exportMap.maxScale() }));
  expect(can.side, 'the device says how large a picture it will draw').toBeGreaterThan(1024);
  expect(can.size.x * can.max, 'and nothing offered is past it').toBeLessThanOrEqual(can.side);
  expect(can.size.y * can.max).toBeLessThanOrEqual(can.side);

  await openExport(page, 'png', 1);
  for (const s of [1, 2, 3, 4]) {
    const button = page.locator(`#exportDialog [data-k="scale"][data-v="${s}"]`);
    expect(await button.isDisabled(), `${s}x is offered only where it can be drawn`).toBe(s > can.max);
  }
  await page.locator('#exportDialog [data-act="close"]').first().click();
});

/* ---------- a picture is never half a map ---------- */

// The engine calls a source loaded as soon as nothing is in flight, and a tile that came back 404 is not in flight
// either. Past the provider's deepest level - or with the device offline - that made a picture with no base map in
// it at all, saved without a word.
test('a sharper base map that will not load gives a picture at screen detail, and says so', async ({ page }) => {
  await start(page);
  // the view's own level is answered; a level deeper is refused, as a provider past its levels does
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    const u = route.request().url();
    const head = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (!/\.(png|jpe?g|webp)(\?|$)/i.test(u)) return route.abort();
    if (/\/13\/\d+\/\d+/.test(u)) return route.fulfill({ status: 404, headers: head, body: '' });
    return route.fulfill({ status: 200, contentType: 'image/png', headers: head, body: TILE_PNG });
  });
  await page.evaluate(() => { MB.setBasemap('osm'); MB.test.setView(40.7128, -74.006, 12); });
  await page.waitForFunction(() => !MB.test.moving());
  await expect.poll(() => page.evaluate(() => MB.test.baseMapTally().got), 'the view\'s own tiles are in').toBeGreaterThan(3);

  await catchSaves(page);
  try {
    const at = (await exportMap(page, 'png', 2)).at;
    const status = await page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent);
    expect(status, 'the picture says the sharper tiles did not come').toContain('screen detail');
    const [bare] = await pixelsOf(page, at, [{ x: BARE.x * 2, y: BARE.y * 2 }]);
    expect(isColor(bare, MAP_TILE, 24), `the base map is in the picture, not a blank map (${JSON.stringify(rgb(bare))})`).toBe(true);
  } finally { await letSaveAgain(page); }
});

/* A picture asked for while the tiles of the view are still coming, and some of them are refused. One tile that failed
 * made the engine call the base map loaded, with all the others on their way: the picture had no map in it, and nothing
 * was said. The refused ones are refused at once and the rest come late. */
const NOT_ALL = 'some of the map tiles did not load', SCREEN_DETAIL = 'the map is at screen detail';
// (the first tile of each level, whatever part of a blended one is asked for)
const first = () => { const seen = {}; return (z, x, y) => (seen[z] = seen[z] || x + '/' + y) === x + '/' + y; };
const REFUSED = {
  'none is refused': () => () => false,
  'one is refused': first,
  'only one of the sharper ones is refused': () => { const one = first(); return (z, x, y) => z === 13 && one(z, x, y); },
  'half of them are refused': () => (z, x, y) => (x + y) % 2 === 1,
  'all of them are refused': () => () => true
};
for (const { map, scale, format, refused, covered, says } of [
  { scale: 1, refused: 'none is refused', covered: [0.98, 1], says: [] },
  { scale: 1, refused: 'one is refused', covered: [0.85, 0.95], says: [NOT_ALL] },
  { scale: 1, refused: 'half of them are refused', covered: [0.4, 1], says: [NOT_ALL] },
  { scale: 1, refused: 'all of them are refused', covered: [0, 0], says: [NOT_ALL] },
  { scale: 1, format: 'jpeg', refused: 'one is refused', covered: [0.85, 0.95], says: [NOT_ALL] },
  { scale: 1, format: 'pdf', refused: 'one is refused', says: [NOT_ALL] },
  { scale: 2, refused: 'none is refused', covered: [0.98, 1], says: [] },
  { scale: 2, refused: 'only one of the sharper ones is refused', covered: [0.98, 1], says: [SCREEN_DETAIL] },
  { scale: 2, refused: 'one is refused', covered: [0.85, 0.95], says: [SCREEN_DETAIL, NOT_ALL] },
  { scale: 2, refused: 'all of them are refused', covered: [0, 0], says: [SCREEN_DETAIL, NOT_ALL] },
  { scale: 4, refused: 'one is refused', covered: [0.85, 0.95], says: [SCREEN_DETAIL, NOT_ALL] },
  { map: 'blended', scale: 1, refused: 'one is refused', covered: [0.85, 0.95], says: [NOT_ALL] },
  { map: 'blended', scale: 2, refused: 'none is refused', covered: [0.98, 1], says: [] }
]) {
  test(`a ${format || 'png'} at ${scale}x of a ${map || 'plain'} map whose tiles are late: ${refused}`, async ({ page }) => {
    const LATE = scale === 4 ? 300 : 1000, refuse = REFUSED[refused]();
    await start(page, { tiles: true });
    if (map === 'blended') await blendedMap(page, () => true);
    else await page.evaluate(() => MB.setBasemap('osm'));
    await tilesIn(page);
    await catchSaves(page);
    await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), async route => {
      const m = /(\d+)\/(\d+)\/(\d+)\.png/.exec(route.request().url());
      if (!m || refuse(+m[1], +m[2], +m[3])) return route.abort();
      await new Promise(r => setTimeout(r, LATE));
      return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: TILE_PNG }).catch(() => {});
    });
    try {
      await openExport(page, format || 'png', scale);
      await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 12)); // somewhere new, and at once:
      const { at: n } = await runExport(page);
      const status = await page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent);
      for (const what of [NOT_ALL, SCREEN_DETAIL]) expect(status.includes(what), `"${what}" in "${status}"`).toBe(says.includes(what));
      if (!covered) return;
      const { w, h } = await page.evaluate(() => { const s = MB.test.size(); return { w: s.x, h: s.y }; });
      const points = [];
      for (let x = 20; x < w; x += 40) for (let y = 20; y < h; y += 40) points.push({ x: x * scale, y: y * scale });
      const share = (await pixelsOf(page, n, points)).filter(px => px[1] - px[0] > 40).length / points.length;
      expect(share, 'of the picture has the map in it').toBeGreaterThanOrEqual(covered[0]);
      expect(share).toBeLessThanOrEqual(covered[1]);
    } finally { await letSaveAgain(page); }
  });
}

// The map gone to a place past the levels there are goes back to the deepest one, a level at a time. A picture asked for on
// the way has it, and is not taken between two of them.
for (const scale of [1, 2]) {
  test(`a picture at ${scale}x taken on the way past the levels there are has the deepest one in it`, async ({ page }) => {
    await start(page, { tiles: true });
    await page.evaluate(() => { MB.setBasemap('osm'); MB.test.setView(40.7128, -74.006, 12); });
    await tilesIn(page);
    await catchSaves(page);
    await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), async route => {
      const m = /\/(\d+)\/\d+\/\d+\.png/.exec(route.request().url());
      if (m && +m[1] <= 12) return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: TILE_PNG });
      await new Promise(r => setTimeout(r, 250));
      return route.abort().catch(() => {});
    });
    try {
      await openExport(page, 'png', scale);
      await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 15));
      const { at: n } = await runExport(page);
      const { w, h } = await page.evaluate(() => { const s = MB.test.size(); return { w: s.x, h: s.y }; });
      const points = [];
      for (let x = 20; x < w; x += 40) for (let y = 20; y < h; y += 40) points.push({ x: x * scale, y: y * scale });
      const share = (await pixelsOf(page, n, points)).filter(px => px[1] - px[0] > 40).length / points.length;
      expect(share, 'of the picture has the map in it').toBeGreaterThanOrEqual(0.98);
      await expect(page.locator('#exportDialog .export-status'), 'and it is said that it is not at its own detail').toContainText(NOT_ALL);
    } finally { await letSaveAgain(page); }
  });
}

/* Tiles that never answer. The export waits for them, for so long and no longer, and can be called off meanwhile. */
const statusText = page => page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent);
// Every tile asked for from now on that `held` picks (all of them by default) is kept waiting until let go of.
async function holdTiles(page, held) {
  let go;
  const gate = new Promise(done => { go = done; });
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), async route => {
    const m = /(\d+)\/(\d+)\/(\d+)\.png/.exec(route.request().url());
    if (!m) return route.abort();
    if (!held || held(+m[1], +m[2], +m[3])) await gate;
    return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: TILE_PNG }).catch(() => {});
  });
  return go;
}
async function newYork(page) {
  await start(page, { tiles: true });
  await page.evaluate(() => { MB.setBasemap('osm'); MB.test.setView(40.7128, -74.006, 12); });
  await tilesIn(page);
  await catchSaves(page);
}

for (const [how, scale] of [['Esc', 1], ['Cancel', 1], ['Esc', 2], ['Cancel', 2], ['✕', 2]]) {
  test(`an export at ${scale}x that waits for tiles is called off by ${how}, and leaves everything as it was`, async ({ page }) => {
    await newYork(page);
    const id = await addFeature(page, SHAPE);
    await click(page, await center(page, id));
    expect((await selected(page)).id).toBe(id);
    const go = await holdTiles(page);
    try {
      await openExport(page, 'png', scale);
      if (scale === 1) await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 12)); // (at 2x the sharper ones are waited for)
      const before = await page.evaluate(() => ({ view: MB.test.view(), told: MB.test.baseMapTold() }));
      await page.locator('#exportDialog [data-act="export"]').click();
      const dlg = page.locator('#exportDialog'), status = dlg.locator('.export-status');
      await expect(status, 'how many are still to come').toHaveText(scale === 1 ? /^Loading map tiles… \d+ to go$/ : /^Loading sharper map tiles… \d+ to go$/);
      await expect(dlg.locator('[data-k="format"]').first(), 'the choices are held').toBeDisabled();
      // a click beside the dialog closes it at other times: easily done by mistake, it calls nothing off
      await page.mouse.click(5, 400);
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => MB.exportMap.busy)).toBe(true);

      const at = Date.now();
      if (how === 'Esc') await page.keyboard.press('Escape');
      else await dlg.locator(how === 'Cancel' ? '.export-actions [data-act="close"]' : '.modal-x').click();
      await expect(status).toHaveText('Canceled: nothing was saved.');
      expect(Date.now() - at, 'at once').toBeLessThan(3000);
      expect(await page.evaluate(() => window.savedFiles.length), 'nothing was saved').toBe(0);
      expect(await page.evaluate(() => ({ view: MB.test.view(), told: MB.test.baseMapTold() })), 'the map and its base map are what they were').toEqual(before);
      expect((await selected(page) || {}).id, 'what was selected still is').toBe(id);
      await expect(dlg.locator('[data-act="export"]'), 'and it can be done again').toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(dlg, 'now Esc closes the dialog').toBeHidden();

      go();
      await tilesIn(page);
      await openExport(page, 'png', scale);
      await runExport(page);
    } finally { go(); await letSaveAgain(page); }
  });
}

// The key pressed with the keyboard where the export left it, in the dialog: it reaches the dialog's own Esc as well.
test('one Esc calls the export off, the next closes the dialog, and the selection is kept', async ({ page }) => {
  await newYork(page);
  const id = await addFeature(page, SHAPE);
  await click(page, await center(page, id));
  const go = await holdTiles(page);
  try {
    await openExport(page, 'png', 2);
    const dlg = page.locator('#exportDialog'), status = dlg.locator('.export-status');
    await dlg.locator('[data-act="export"]').focus();
    await page.keyboard.press('Enter');
    await expect(status).toContainText('to go');
    await page.keyboard.press('Escape');
    await expect(status).toHaveText('Canceled: nothing was saved.');
    await page.waitForTimeout(300);
    await expect(dlg, 'still there, with what became of it').toBeVisible();
    await expect(dlg.locator('[data-act="export"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
    expect((await selected(page) || {}).id).toBe(id);
    expect(await page.evaluate(() => window.savedFiles.length)).toBe(0);
  } finally { go(); await letSaveAgain(page); }
});

for (const [scale, most] of [[1, 24000], [2, 30000]]) {
  test(`tiles that never answer hold up a picture at ${scale}x for ${most / 1000} seconds at most`, async ({ page }) => {
    await newYork(page);
    const go = await holdTiles(page);
    try {
      await openExport(page, 'png', scale);
      await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 12));
      const at = Date.now();
      await page.locator('#exportDialog [data-act="export"]').click();
      await page.waitForFunction(() => window.savedFiles.length > 0, null, { timeout: 45000 });
      expect(Date.now() - at).toBeLessThan(most);
      expect(await statusText(page)).toContain(NOT_ALL);
    } finally { go(); await letSaveAgain(page); }
  });
}

test('a tile that comes just before the map is drawn is in the picture, and is not called missing', async ({ page }) => {
  await newYork(page);
  let one = '';
  const go = await holdTiles(page, (z, x, y) => { const t = [z, x, y].join('/'); return (one = one || t) === t; });
  try {
    await openExport(page, 'png', 1);
    // given up on at once, and then waited for as the map is drawn
    await page.evaluate(() => { Object.assign(MB.exportMap.waits, { tiles: 1500, last: 9000 }); MB.test.setView(-33.8688, 151.2093, 12); });
    await page.locator('#exportDialog [data-act="export"]').click();
    await expect.poll(() => statusText(page), { timeout: 15000, intervals: [50] }).toBe('Drawing the map…');
    go();
    await page.waitForFunction(() => window.savedFiles.length > 0);
    expect(await statusText(page)).not.toContain(NOT_ALL);
    const { w, h } = await page.evaluate(() => { const s = MB.test.size(); return { w: s.x, h: s.y }; });
    const points = [];
    for (let x = 20; x < w; x += 40) for (let y = 20; y < h; y += 40) points.push({ x, y });
    expect((await pixelsOf(page, 0, points)).filter(px => px[1] - px[0] > 40).length / points.length, 'of the picture has the map in it').toBeGreaterThanOrEqual(0.98);
  } finally { go(); await letSaveAgain(page); }
});

// What follows the base map - the busy pill above all - listens to the one the app holds, and an export puts
// another one in its place for the length of the picture.
test('the map still says when it is loading tiles after an export', async ({ page }) => {
  await start(page, { tiles: true });
  await page.evaluate(() => { MB.setBasemap('osm'); MB.test.setView(40.7128, -74.006, 12); });
  await page.waitForFunction(() => !MB.test.moving());
  await catchSaves(page);
  try { await exportMap(page, 'png', 2); } finally { await letSaveAgain(page); }

  // somewhere new: its tiles have to be loaded, and the map has to say so
  let seen = false;
  const watch = setInterval(async () => {
    try { if (await page.evaluate(() => { const e = document.querySelector('.mb-busy'); return !!e && !e.classList.contains('hidden') && /tiles/.test(e.textContent); })) seen = true; } catch (e) { /* gone */ }
  }, 50);
  await page.evaluate(() => MB.test.setView(-33.8688, 151.2093, 12));
  await page.waitForTimeout(2000);
  clearInterval(watch);
  expect(seen, 'the pill shows for the base map on screen, which is not the one the picture borrowed').toBe(true);
});

// A picture is read by forcing the map to another density for one frame. Handing that density back afterwards as a
// number leaves it forced, and the map stops following the screen it is on - another monitor, a browser zoom.
test('the map follows the screen again after a picture has been taken of it', async ({ page }) => {
  await start(page, { tiles: true });
  expect(await page.evaluate(() => MB.test.densityForced()), 'nothing is forced on a map nobody has exported from').toBe(false);
  await catchSaves(page);
  try { await exportMap(page, 'png', 2); } finally { await letSaveAgain(page); }
  expect(await page.evaluate(() => MB.test.densityForced()), 'and nothing is forced on it afterwards either').toBe(false);
});

// Standing ground is covered with pictures the engine keeps, and at 2x the base map on screen is hidden under a sharper
// one for the picture and shown again after it: neither may stay in those pictures as it was.
test('on standing ground a picture at 2x has the base map in it once, and the screen has it back afterwards', async ({ page }) => {
  await start(page, { tiles: true });
  await page.route('https://tiles.mapterhorn.com/**', r => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' }, body: flatPng(512, 0) }));
  await page.evaluate(() => { MB.terrain.setThreeD(true); MB.test.setCamera(0, 45); });
  await still(page);
  await page.waitForFunction(() => MB.test.ground().up && MB.test.ground().whole);
  await catchSaves(page);
  try {
    for (const [scale, what] of [[1, 'before'], [2, 'the picture'], [1, 'what the screen shows afterwards']]) {
      const file = await exportMap(page, 'png', scale);
      const [bare] = await pixelsOf(page, file.at, [{ x: BARE.x * scale, y: BARE.y * scale }]);
      expect(isColor(bare, MAP_TILE, 4), what + ', ' + scale + 'x: ' + JSON.stringify(rgb(bare))).toBe(true);
      await page.waitForTimeout(500);
    }
  } finally { await letSaveAgain(page); }
});

// The engine's frame and the page over it are read one after the other. A window resized in between would leave the
// two drawn for different maps - shapes half a screen from their own labels.
test('a window resized while the picture is being drawn gives one whole picture, not two halves', async ({ page }) => {
  await start(page, { tiles: true });
  await addFeature(page, SHAPE);
  await catchSaves(page);
  try {
    await openExport(page, 'png', 2);
    const before = await page.evaluate(() => window.savedFiles.length);
    await page.locator('#exportDialog [data-act="export"]').click();
    await page.waitForFunction(() => /Drawing the map/.test((document.querySelector('.export-status') || {}).textContent || ''));
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.waitForFunction(n => window.savedFiles.length > n, before);

    const now = await size(page);
    const head = pngHeader(await headOf(page, before, 32));
    expect([head.w, head.h], 'the picture is the map as it is now, at the resolution asked for').toEqual([now.x * 2, now.y * 2]);
  } finally { await letSaveAgain(page); }
});

// Past the graphics driver's own limit the engine draws a smaller picture and the whole thing used to be stretched
// to the size that was asked for. What is offered is what will really be drawn.
test('a picture at the deepest resolution offered really has that many pixels in it', async ({ page }) => {
  await start(page, { tiles: true });
  const max = await page.evaluate(() => MB.exportMap.maxScale());
  expect(max, 'this device draws more than the screen\'s own pixels').toBeGreaterThan(1);
  await catchSaves(page);
  try {
    const at = (await exportMap(page, 'png', max)).at;
    const z = await size(page);
    const head = pngHeader(await headOf(page, at, 32));
    expect([head.w, head.h], 'every pixel that was asked for').toEqual([z.x * max, z.y * max]);
    const status = await page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent);
    expect(status, 'and nothing to apologise for').not.toContain('drew it at');
  } finally { await letSaveAgain(page); }
});

// A blended base map of two sublayers, whose overlay is answered or refused address by address: over(z, x, y) says
// whether that tile of the overlay is there. The view is put at level 12, all of its tiles in.
async function blendedMap(page, over, at) {
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    const u = route.request().url();
    const head = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (!/\.(png|jpe?g|webp)(\?|$)/i.test(u)) return route.abort();
    const m = /\/over\/(\d+)\/(\d+)\/(\d+)\.png/.exec(u);
    if (m && !over(+m[1], +m[2], +m[3])) return route.fulfill({ status: 404, headers: head, body: '' });
    return route.fulfill({ status: 200, contentType: 'image/png', headers: head, body: TILE_PNG });
  });
  await page.evaluate(([lat, lng]) => {
    MB.settings.providers = [{
      id: 'bl', name: 'Blend', type: 'multi', key: '', maxZoom: 18, tileSize: 256, format: 'image/png',
      url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', attribution: 'Blend fixture', alphas: [1, 0.5],
      sublayers: [
        { type: 'xyz', url: 'https://tiles.example.com/under/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, tileSize: 256 },
        { type: 'xyz', url: 'https://tiles.example.com/over/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 18, tileSize: 256 }
      ]
    }];
    MB.test.setView(lat, lng, 12);
    MB.setBasemap('custom:bl');
  }, at || [40.7128, -74.006]);
  await tilesIn(page);
}
async function tilesIn(page) {
  await page.waitForFunction(() => !MB.test.moving());
  // (every tile asked for has been answered, and nothing more was asked for since the last look)
  let last = '';
  await expect.poll(async () => {
    const t = await page.evaluate(() => MB.test.baseMapTally()), was = last;
    last = JSON.stringify(t);
    return t.got > 3 && t.asked === t.got + t.failed + t.canceled && last === was;
  }, { message: 'the tiles of the view are in', intervals: [250] }).toBe(true);
}
// What the export says once a 2x picture of the map as it is has been written.
async function statusOfExport(page, scale) {
  await catchSaves(page);
  try {
    await exportMap(page, 'png', scale || 2);
    return await page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent);
  } finally { await letSaveAgain(page); }
}

// A blended base map whose overlay stops short of the deeper level: every tile comes back, each one short of the
// overlay. "Loaded" and "nothing failed" are both true of that, and the picture lost the overlay without a word.
test('a sharper base map whose overlay does not reach it is not used either', async ({ page }) => {
  await start(page);
  await blendedMap(page, z => z !== 13); // only at the deeper level
  expect(await page.evaluate(() => MB.test.baseMapTally().partial), 'whole on screen: the overlay answers at this level').toBe(0);
  expect(await statusOfExport(page), 'the picture is at screen detail, where the overlay is in it').toContain('screen detail');
});

// One tile of the overlay missing on screen is not the overlay being down.
test('one short tile on screen does not let a sharper base map lose the whole overlay', async ({ page }) => {
  await start(page);
  const hole = await page.evaluate(() => { MB.test.setView(40.7128, -74.006, 12); return MB.test.tileCover(40.7128, -74.006); });
  await blendedMap(page, (z, x, y) => z !== 13 && !(z === 12 && x === hole.x && y === hole.y));
  expect(await page.evaluate(() => MB.test.baseMapTally().partial), 'one tile of the view is short of the overlay').toBe(1);
  expect(await statusOfExport(page), 'the picture is at screen detail, with the overlay on all but that tile').toContain('screen detail');
  const now = await page.evaluate(() => ({ deeper: MB.test.sharperBaseMap(2).zoomOffset, maps: MB.test.baseMapTold().length }));
  expect(now, 'and the map is left with the one base map it had').toEqual({ deeper: 1, maps: 1 });
});

// The counts of the base map on screen are of everywhere it has been, and only this view is in the picture.
test('tiles that were short somewhere else say nothing about this view', async ({ page }) => {
  await start(page);
  const west = await page.evaluate(() => { MB.test.setView(40.7128, -74.006, 12); return MB.test.tileCover(40.7128, -74.006).x - 20; });
  await blendedMap(page, (z, x) => (z === 12 ? x > west : z !== 13), [40.7128, -77]); // nothing of the overlay out west
  expect(await page.evaluate(() => MB.test.baseMapTally().partial), 'every tile is short of the overlay there').toBeGreaterThan(3);
  await page.evaluate(() => MB.test.setView(40.7128, -74.006, 12));
  await tilesIn(page);
  expect(await statusOfExport(page), 'here the overlay is whole on screen and gone a level deeper').toContain('screen detail');
});

// Where a regional overlay ends, the tile on screen reaches past the covered ground, and of the deeper ones on it some
// lie wholly outside: they have no overlay to lose.
// The edge in several places of the view, near its two sides as well (at the last, every tile on screen is whole), and
// once at four times the pixels.
for (const [edge, scale] of [[-74.05, 2], [-73.99, 2], [-74.1, 2], [-74.15, 2], [-74.05, 4], [-73.9, 2]]) {
  test(`the edge of a regional overlay in view is no reason to leave the sharper base map (${edge}, ${scale}x)`, async ({ page }) => {
    await start(page);
    await blendedMap(page, (z, x) => x / Math.pow(2, z) * 360 - 180 < edge); // the overlay covers what is west of it
    expect(await page.evaluate(() => { const t = MB.test.baseMapTally(); return t.partial < t.got; }), 'the overlay is on some of the view, or all of it').toBe(true);
    expect(await statusOfExport(page, scale)).not.toContain('screen detail');
  });
}

// The same edge, and the overlay stops a level deeper: now it is lost, and the edge must not hide that.
test('an overlay that ends in view and stops at the deeper level is still missed', async ({ page }) => {
  await start(page);
  await blendedMap(page, (z, x) => z !== 13 && x / Math.pow(2, z) * 360 - 180 < -74.05);
  expect(await statusOfExport(page)).toContain('screen detail');
});

// Only the row of tiles at the top of the view has the overlay, and the picture holds half of that row's children: no
// place there is in it entire, and still the overlay is gone.
test('an overlay lying only along the edge of the picture is missed as well', async ({ page }) => {
  await start(page);
  const row = await page.evaluate(() => { MB.test.setView(40.7128, -74.006, 12); return MB.test.tileCover(40.7128, -74.006).y - 2; });
  await blendedMap(page, (z, x, y) => z === 12 && y === row);
  expect(await page.evaluate(() => { const t = MB.test.baseMapTally(); return t.partial > 0 && t.partial < t.got; }), 'that row is in view').toBe(true);
  expect(await statusOfExport(page)).toContain('screen detail');
});

// And where the overlay really is down, falling back would lose the detail and win nothing.
test('a sharper base map is still used when the overlay is just as absent on screen', async ({ page }) => {
  await start(page);
  await blendedMap(page, () => false);
  expect(await statusOfExport(page), 'the sharper map is no worse than the one on screen').not.toContain('screen detail');
});

// A project opened while the picture waits for tiles puts another map on screen. The picture would be of that one,
// saved under the name of the project that is gone.
test('a project opened while the picture is being made stops it, and says so', async ({ page }) => {
  await start(page, { tiles: true });
  await addFeature(page, SHAPE);
  await catchSaves(page);
  try {
    await openExport(page, 'png', 2);
    await page.locator('#exportDialog [data-act="export"]').click();
    await page.waitForFunction(() => /Loading|Drawing/.test((document.querySelector('.export-status') || {}).textContent || ''));
    await page.evaluate(() => MB.newProject());
    await expect.poll(() => page.evaluate(() => MB.exportMap.dlg.querySelector('.export-status').textContent),
      { message: 'the picture is given up on in plain words' }).toContain('The map changed');
    expect(await page.evaluate(() => window.savedFiles.length), 'and nothing was saved').toBe(0);
    expect(await page.evaluate(() => MB.exportMap.busy), 'the dialog can be used again').toBe(false);
  } finally { await letSaveAgain(page); }
  await page.locator('#exportDialog [data-act="close"]').first().click();
});

// A picture of a turned map has to say which way north is, as any printed map does.
test('a picture of a turned map carries a north arrow, and a north-up one does not', async ({ page }) => {
  await start(page, { tiles: true });
  await catchSaves(page);
  try {
    // north-up: the corner beside the logo is the map and nothing else
    const flatAt = (await exportMap(page, 'png', 1)).at;
    const z = await size(page);
    const corner = { x: 92, y: 32 };
    const [flat] = await pixelsOf(page, flatAt, [corner]);
    expect(isColor(flat, MAP_TILE, 24), `the bare map beside the logo (${JSON.stringify(rgb(flat))})`).toBe(true);
    expect(z.x).toBeGreaterThan(200);

    await page.evaluate(() => MB.test.setCamera(73, 0));
    await page.waitForFunction(() => !MB.test.moving());
    const turnedAt = (await exportMap(page, 'png', 1)).at;
    // the arrow is drawn in the app's accent, which is nothing the map itself is made of
    // the needle's north half is drawn in the app's accent, which is nothing the map itself is made of
    const box = [];
    for (let x = 70; x <= 120; x += 3) for (let y = 12; y <= 56; y += 3) box.push({ x, y });
    const near = await pixelsOf(page, turnedAt, box);
    expect(near.some(px => px[0] > 150 && px[1] < 140 && px[2] < 110), 'a needle beside the logo').toBe(true);
    // and nothing of it is on the north-up picture
    const wasBox = await pixelsOf(page, flatAt, box);
    expect(wasBox.some(px => px[0] > 150 && px[1] < 140 && px[2] < 110), 'and none on a north-up one').toBe(false);
  } finally { await letSaveAgain(page); }
});
