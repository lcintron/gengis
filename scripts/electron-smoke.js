#!/usr/bin/env node
/* The desktop app, started and used without a person: npm run smoke
 *
 * It starts the Electron shell from this very tree, waits for the map to be drawn, puts an object on it, saves the
 * project to a file through the app's own Save, opens that file again and checks that what comes back is what went
 * in. A screenshot of the window is left beside the file.
 *
 * Everything it writes goes in a folder of its own under the system's temporary directory - its Electron user data,
 * its projects folder and its screenshot - and that folder is removed at the end. It never touches the user's own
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
const STEP = [];                    // what has been checked, printed at the end
const say = (ok, what) => { STEP.push((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) throw new Error(what); };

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

  let app = null;
  try {
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData],
      cwd: ROOT,
      env: Object.assign({}, process.env, { GENGIS_SMOKE: '1' }),
      timeout: 60000
    });
    const page = await app.firstWindow();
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
      const f = MB.restoreFeature({ type: 'polygon', name: 'Smoke square',
        latlngs: [[ll(300, 250), ll(500, 250), ll(500, 400), ll(300, 400)]],
        style: Object.assign(MB.deepClone(MB.currentStyle), { fill: true, fillOpacity: 0.4 }) });
      MB.commit('add');
      return { id: f.mb.id, at: MB.test.center(f.mb.id) };
    });
    say(!!made.id, 'an object is drawn on the map');
    say(await page.evaluate(p => MB.test.pickAt(p.x, p.y) === p.id, { x: made.at.x, y: made.at.y, id: made.id }),
      'and the map finds it where it is drawn');

    await page.screenshot({ path: path.join(scratch, 'window.png') });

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
  } finally {
    if (app) await app.close().catch(() => {});
    // what it wrote goes with it
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (e) { /* a file still held open: the system clears it */ }
  }
}

main().then(
  () => { console.log(STEP.join('\n')); console.log('\nThe desktop app works: started, drew the map, saved a project to a file and opened it again.'); },
  e => {
    console.log(STEP.join('\n'));
    console.error('\nThe desktop app smoke test failed: ' + ((e && e.message) || e));
    process.exitCode = 1;
  }
);
