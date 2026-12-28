'use strict';
// The desktop app's smoke test (scripts/electron-smoke.js), held to its promises.
//
// The script itself starts Electron, which needs a desktop session, so it is run by hand or by a job (npm run
// smoke) and not from here. What is checked here is what it may touch: a run of it must write nothing outside a
// folder of its own under the system's temporary directory - never the user's app data, their Documents or their
// Downloads - and must clear that folder up again. Those are read off the script, because a smoke test that
// quietly started saving into someone's Documents is exactly the kind of thing nobody notices until it has.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'electron-smoke.js');
const src = fs.readFileSync(SCRIPT, 'utf8');
// The code alone: what the script says about the user's folders in its comments is not what it does with them.
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n');

test('npm run smoke starts the desktop app from this tree', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.smoke, 'node scripts/electron-smoke.js', 'one way to run it, named in package.json');
  assert.match(src, /_electron: electron/, 'it drives the Electron shell itself');
  assert.match(src, /args: \['\.', '--user-data-dir=' \+ userData\]/, 'with a user data folder of its own');
  assert.match(src, /cwd: ROOT/, 'and this tree as the app');
});

test('it writes only inside a folder of its own, and takes that folder away again', () => {
  assert.match(src, /mkdtempSync\(path\.join\(os\.tmpdir\(\), 'gengis-smoke-'\)\)/,
    'everything it writes is under one folder in the system temporary directory');
  // Every path it builds comes from that folder: the user data, the projects folder and the screenshot.
  for (const name of ['userData', 'projects']) {
    assert.ok(new RegExp('const ' + name + ' = path\\.join\\(scratch,').test(src), name + ' is inside it');
  }
  assert.match(src, /const picture = path\.join\(scratch, PICTURE\)/, 'and so is the picture it takes');
  for (const m of code.matchAll(/screenshot\(\{ path: (\w+)/g)) assert.equal(m[1], 'picture', 'every picture it takes');

  // The folders it must never reach for.
  for (const bad of [/Downloads/i, /app\.getPath/, /homedir\(\)/, /Documents/]) {
    assert.ok(!bad.test(code), 'it never names ' + bad + ': those are the user\'s own folders');
  }
});

test('the app saves where the run told it to, not where the shell would by itself', () => {
  // The shell keeps the projects folder in its own state file (electron/files.js): the run writes that file before
  // the app starts, so no folder dialog is ever opened and the default - the user's Documents - is never used.
  assert.match(src, /desktop-files\.json/, 'the run writes the shell\'s own state file');
  assert.match(src, /folder: projects/, 'naming the projects folder it made');
  assert.match(src, /path\.resolve\(String\(where \|\| ''\)\) === path\.resolve\(projects\)/,
    'and it checks the app really is saving there before it saves anything');
  const files = fs.readFileSync(path.join(ROOT, 'electron', 'files.js'), 'utf8');
  assert.match(files, /const stateFile = \(\) => path\.join\(app\.getPath\('userData'\), 'desktop-files\.json'\)/,
    'which is where the shell reads it from');
});

test('the folder goes when the run ends, but for the picture of a run that failed', () => {
  const { tidy, PICTURE } = require(SCRIPT);
  const run = (failed, picture) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengis-smoke-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'user-data'));
      fs.writeFileSync(path.join(dir, 'user-data', 'state'), 'x');
      if (picture) fs.writeFileSync(path.join(dir, PICTURE), 'x');
      const said = tidy(dir, failed);
      return { said: said && path.relative(dir, said), left: fs.existsSync(dir) ? fs.readdirSync(dir) : null };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(run(false, true), { said: '', left: null }, 'a run that held leaves nothing');
  assert.deepEqual(run(true, true), { said: PICTURE, left: [PICTURE] }, 'one that failed leaves the picture and names it');
  assert.deepEqual(run(true, false), { said: '', left: null }, 'and nothing where it never got as far as one');
});

test('the map has to have drawn something: its middle is looked at for more than one color', () => {
  const { colorsIn } = require(SCRIPT);
  const picture = { width: 20, height: 10, data: Buffer.alloc(20 * 10 * 4, 24) };
  const middle = { x: 6, y: 3, w: 8, h: 4 };
  assert.equal(colorsIn(picture, middle), 1, 'a map that drew nothing is one flat color');
  picture.data[0] = 200;
  assert.equal(colorsIn(picture, middle), 1, 'and something in a corner of the window is not the map');
  picture.data[(4 * 20 + 10) * 4] = 200;
  assert.equal(colorsIn(picture, middle), 2);
  assert.equal(colorsIn(picture, { x: 100, y: 100, w: 8, h: 4 }), 0, 'a box outside the picture holds nothing');
  assert.match(code, /say\(colors > 1,/, 'and the run fails on fewer than two');
});
