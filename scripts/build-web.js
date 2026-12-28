#!/usr/bin/env node
/* GenGIS - the web app as the Android app carries it: the same files the site and the desktop app ship, copied into
 * www/ (Capacitor's webDir). Run before `npx cap sync android` (npm run android:sync does both). */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'www');
// What the app needs at run time (as in package.json build.files, without the desktop app's own code).
const FILES = ['index.html', 'sw.js', 'manifest.webmanifest', 'LICENSE'];
const DIRS = ['css', 'js', 'vendor', 'data', 'icons']; // (the splash images go in as Android resources: android-prepare.js)

// Libraries the app no longer loads, kept in the tree for the tests alone (package.json build.files leaves them out too).
const LEFT_OUT = ['vendor/leaflet', 'vendor/geoman'];

// Every file that goes in, by its path from the root.
function webFiles() {
  const out = FILES.slice();
  const walk = dir => {
    if (LEFT_OUT.includes(dir)) return;
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.isDirectory()) walk(dir + '/' + e.name); else out.push(dir + '/' + e.name);
    }
  };
  DIRS.forEach(walk);
  return out;
}

function main() {
  const files = webFiles();
  fs.rmSync(OUT, { recursive: true, force: true });
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
  }
  console.log('www/: ' + files.length + ' files');
}

if (require.main === module) main();
module.exports = { webFiles };
