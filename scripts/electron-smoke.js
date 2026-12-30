#!/usr/bin/env node
/* The desktop app, started and used without a person: npm run smoke
 *
 * It starts the Electron shell from this very tree, waits for the map to be drawn, puts an object on it, saves the
 * project to a file through the app's own Save, opens that file again and checks that what comes back is what went
 * in. The map must really have drawn: the middle of it is looked at in a picture of the window, on an object of the
 * run's own, so it needs no network.
 *
 * Everything it writes goes in a folder of its own under the system's temporary directory - its Electron user data,
 * its projects folder and its screenshot - and that folder is removed at the end; when something did not
 * hold, the screenshot alone is kept and the run says where it is. It never touches the user's own
 * app data, their Documents or their Downloads: the projects folder is written into the shell's own state file
 * before the app starts (electron/files.js reads it from the user data folder), so no dialog is ever opened and no
 * default folder is ever used.
 *
 * Exit code 0 if everything held, 1 with a line saying what did not.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PICTURE = 'window.png';       // the screenshot, in the run's own folder
const STEP = [];                    // what has been checked, printed at the end
const say = (ok, what) => { STEP.push((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) throw new Error(what); };

// How many different colors there are in a box of a picture ({ width, height, data }: four bytes a pixel).
function colorsIn(picture, box) {
  const seen = new Set();
  const x1 = Math.min(picture.width, box.x + box.w), y1 = Math.min(picture.height, box.y + box.h);
  for (let y = Math.max(0, box.y); y < y1; y++) {
    for (let x = Math.max(0, box.x); x < x1; x++) {
      const i = (y * picture.width + x) * 4;
      seen.add(picture.data[i] + ',' + picture.data[i + 1] + ',' + picture.data[i + 2]);
    }
  }
  return seen.size;
}

// What a run leaves behind: nothing, or only its screenshot when it failed. Answers where that is, if there is one.
function tidy(scratch, failed) {
  const picture = path.join(scratch, PICTURE), keep = failed && fs.existsSync(picture);
  for (const f of keep ? fs.readdirSync(scratch).filter(n => n !== PICTURE).map(n => path.join(scratch, n)) : [scratch]) {
    try { fs.rmSync(f, { recursive: true, force: true }); } catch (e) { /* a file still held open: the system clears it */ }
  }
  return keep ? picture : '';
}

async function main() {
  const { _electron: electron } = require('playwright');

  // A world of its own for this run.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gengis-smoke-'));
  const userData = path.join(scratch, 'user-data');
  const projects = path.join(scratch, 'projects');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(projects, { recursive: true });
  // The shell's own state, written before it starts: this is the projects folder it will save into.
  fs.writeFileSync(path.join(userData, 'desktop-files.json'), JSON.stringify({ folder: projects, projects: {}, approved: [], recent: [] }, null, 1));
  const picture = path.join(scratch, PICTURE);
  let app = null, page = null, failed = true;
  try {
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData],
      cwd: ROOT,
      timeout: 60000
    });
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(String((e && e.message) || e)));

    // 1. the app starts and the map is drawn
    await page.waitForFunction(() => window.MB && MB.test && MB.test.ready(), null, { timeout: 60000 });
    say(true, 'the window opens and the map is ready');
    const engine = await page.evaluate(() => document.getElementById('map').dataset.mbEngine || '');
    say(!!engine, 'the map is drawn by an engine (' + engine + ')');
    say(await page.evaluate(() => MB.test.size().x > 200 && MB.test.size().y > 200), 'and it has a size of its own');

    // 2. it saves into the folder this run gave it, and nowhere else
    const where = await page.evaluate(() => MB.desktopFiles && MB.desktopFiles.available && MB.desktopFiles.folder);
    say(path.resolve(String(where || '')) === path.resolve(projects), 'its projects folder is the one this run made: ' + where);

    const made = await page.evaluate(() => {
      MB.newProject();
      MB.state.projectName = 'Smoke test';
      MB.test.setView(40, -100, 12);
      const ll = (x, y) => { const p = MB.test.toLatLng(x, y); return [p.lat, p.lng]; };
      const x = Math.round(MB.test.size().x / 2), y = Math.round(MB.test.size().y / 2); // a corner of it in the middle of the map
      const f = MB.restoreFeature({ type: 'polygon', name: 'Smoke square',
        latlngs: [[ll(x, y), ll(x + 200, y), ll(x + 200, y + 150), ll(x, y + 150)]],
        style: Object.assign(MB.deepClone(MB.currentStyle), { fill: true, fillOpacity: 0.4 }) });
      MB.commit('add');
      return { id: f.mb.id, at: MB.test.center(f.mb.id) };
    });
    say(!!made.id, 'an object is drawn on the map');
    say(await page.evaluate(p => MB.test.pickAt(p.x, p.y) === p.id, { x: made.at.x, y: made.at.y, id: made.id }),
      'and the map finds it where it is drawn');

    // The picture itself: a map that drew nothing is one flat color, and the corner of the square in the middle of it
    // is the edge, the fill and what is beside them - whatever the network brought.
    const middle = await page.evaluate(() => {
      const r = document.getElementById('map').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, density: devicePixelRatio };
    });
    let colors = 0;
    for (const until = Date.now() + 10000; colors < 2 && Date.now() < until;) {
      await page.screenshot({ path: picture });
      const png = await app.evaluate(({ nativeImage }, file) => {
        const image = nativeImage.createFromPath(file), size = image.getSize();
        return { width: size.width, height: size.height, data: image.toBitmap().toString('base64') };
      }, picture);
      png.data = Buffer.from(png.data, 'base64');
      const at = v => Math.round(v * middle.density) - 30;
      colors = colorsIn(png, { x: at(middle.x), y: at(middle.y), w: 60, h: 60 });
      if (colors < 2) await page.waitForTimeout(250);
    }
    say(colors > 1, 'and it is really there to be seen (colors in the middle of the map: ' + colors + ')');

    const saved = await page.evaluate(() => MB.saveToFile().then(() => MB.desktopFiles.file));
    say(!!saved, 'the project is saved to a file: ' + saved);
    say(path.resolve(path.dirname(String(saved))) === path.resolve(projects), 'inside this run\'s own folder');
    const onDisk = JSON.parse(fs.readFileSync(saved, 'utf8'));
    say(onDisk.name === 'Smoke test' && onDisk.features.length === 1, 'and the file holds the project and its object');

    // 3. and opens it again
    const text = fs.readFileSync(saved, 'utf8');
    const back = await page.evaluate(async t => {
      MB.newProject();
      const what = await MB.openText(t, 'Smoke test.gengis');
      const p = MB.serializeProject();
      return { what, name: p.name, features: p.features.length, first: (p.features[0] || {}).name };
    }, text);
    say(back.what === 'project', 'the file opens as a project');
    say(back.name === 'Smoke test' && back.features === 1 && back.first === 'Smoke square',
      'with the name and the object it was saved with');

    say(errors.length === 0, 'and the page raised nothing' + (errors.length ? ': ' + errors[0] : ''));
    failed = false;
  } finally {
    // the window as it was when something did not hold
    if (failed && page) await page.screenshot({ path: picture, timeout: 10000 }).catch(() => {});
    if (app) await app.close().catch(() => {});
    // what it wrote goes with it
    const kept = tidy(scratch, failed);
    if (kept) STEP.push('\n  The window as it was then: ' + kept);
  }
}

if (require.main === module) main().then(
  () => { console.log(STEP.join('\n')); console.log('\nThe desktop app works: started, drew the map, saved a project to a file and opened it again.'); },
  e => {
    console.log(STEP.join('\n'));
    console.error('\nThe desktop app smoke test failed: ' + ((e && e.message) || e));
    process.exitCode = 1;
  }
);
module.exports = { colorsIn, tidy, PICTURE };
