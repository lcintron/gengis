'use strict';
// The next map library, as it is vendored. vendor/maplibre/ holds the files of the npm package maplibre-gl@5.24.2,
// unedited: the CSP build (which loads its worker from a file of its own instead of a blob, so the app needs no
// script-src blob:), that worker, the stylesheet and the license.
//
// Nothing loads them yet - index.html does not, and the service worker's shell does not list them - so this test is
// all that holds them to being the right files: the version each one says it is, and the digest of the copy that was
// fetched from the registry, checked against the package's own integrity (sha512-DDk/s+91kHQ7FTz967meLpVdb1+H0g8Sn6
// izPaT7Mlm2LUcOk+VqcMjiTxoMuWsnvTnrkcIEgDSx7hIVAcqWWQ==) before it was committed. Replacing a vendored library
// means changing the digest here, in the same commit, which is where a reviewer is asked to look.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const DIR = path.join(ROOT, 'vendor', 'maplibre');
const VERSION = '5.24.2';

// Every file, with the digest of the copy that was fetched, read and committed. Binary-exact (no line-ending
// forgiveness): these are vendored files, never edited, and a checkout that rewrote them has changed a library.
// What makes that true on every machine is .gitattributes (the test below it): without it, a checkout with
// core.autocrlf=true - the Git for Windows default - turns every LF in vendor/ into CRLF, and these digests, these
// sizes and the libraries themselves are no longer what was committed.
const FILES = {
  'maplibre-gl-csp.js': { bytes: 975496, sha256: '14a009703ef66cf393b25ceebec2a2ecaf29d3bca09141b811a94c68bc008ad1' },
  'maplibre-gl-csp-worker.js': { bytes: 457974, sha256: '46c0bbcf88ecb561572360061be97f9dead0e97f2f3acb0f5b4d84e90ffb586c' },
  'maplibre-gl.css': { bytes: 70024, sha256: 'ab1e70d59ec40465bae7e7030da2f3ccf28133fd502e62bd598eefbadfd7a732' },
  LICENSE: { bytes: 5984, sha256: 'ee5fc05a0677eaf69601d2c7db0d9ecd6cc27c3abc1d0733bc9ed34707cf8ef2' }
};

test('the next map library is vendored, file for file, as the package published it', () => {
  assert.deepEqual(fs.readdirSync(DIR).sort(), Object.keys(FILES).sort(),
    'vendor/maplibre holds these files and nothing else');
  for (const [name, want] of Object.entries(FILES)) {
    const buf = fs.readFileSync(path.join(DIR, name));
    assert.equal(buf.length, want.bytes, name + ': the size it was published at');
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), want.sha256,
      `vendor/maplibre/${name} is not the file this test was written against. If the library was updated on purpose, ` +
      'read what changed and put the new version and digests here, in the same commit.');
  }
});

// A vendored library is bytes, and Git has to be told so. This is the whole of what keeps the digests above (and
// every other vendored library) the bytes that were committed, on a checkout made with any line-ending setting.
test('Git is told that the vendored libraries are bytes, not text', () => {
  const attrs = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\s*vendor\/\*\*\s+-text\s*$/m,
    '.gitattributes must keep "vendor/** -text", or a checkout with core.autocrlf=true (the Git for Windows ' +
    'default) rewrites every line ending under vendor/ and repackages libraries we did not write');
});

test('the vendored files say which version they are, and which library', () => {
  const read = name => fs.readFileSync(path.join(DIR, name), 'utf8');
  // The two scripts carry the version in their own license banner and (the main one) in the code itself.
  for (const name of ['maplibre-gl-csp.js', 'maplibre-gl-csp-worker.js']) {
    const src = read(name);
    assert.ok(src.includes('maplibre-gl-js/blob/v' + VERSION + '/LICENSE'), name + ': the banner names ' + VERSION);
    assert.ok(/maplibre/i.test(src), name + ': and names the library');
  }
  assert.ok(read('maplibre-gl-csp.js').includes('"' + VERSION + '"'), 'the script reports ' + VERSION + ' at run time');
  // The stylesheet carries no version of its own, so it is known by its own classes (and by its digest above).
  assert.ok(read('maplibre-gl.css').startsWith('.maplibregl-map{'), 'the stylesheet is the library\'s own');
  assert.match(read('LICENSE'), /MapLibre contributors/, 'the license is the library\'s own');
  assert.match(read('LICENSE'), /Neither the name of MapLibre GL JS/, 'BSD 3-Clause');
});

// The app draws with it now. The page loads the script and the stylesheet, and the service worker's shell keeps all
// three files - the worker among them, because the map cannot draw a tile without it and the installed app has no
// network to fetch it from. (The shell lists exactly what the page loads; a file in one and not the other is either
// a download the app never uses or a file the installed app cannot start without.)
test('the page loads the map library, and the installed app keeps every file of it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(html.includes('<script src="vendor/maplibre/maplibre-gl-csp.js"></script>'), 'index.html loads the CSP build');
  assert.ok(html.includes('<link rel="stylesheet" href="vendor/maplibre/maplibre-gl.css">'), 'and its stylesheet');
  assert.equal(/maplibre-gl\.js|maplibre-gl\.css["'][^>]*\bmodule/.test(html), false, 'and not the standard build');
  for (const f of ['maplibre-gl-csp.js', 'maplibre-gl-csp-worker.js', 'maplibre-gl.css']) {
    assert.ok(sw.includes(`'./vendor/maplibre/${f}'`), 'the service worker keeps ' + f);
  }
  // The worker is set from an absolute address built on the page's own base, because the desktop app runs from
  // file://, where a relative one is resolved against the document and not against the script.
  assert.match(fs.readFileSync(path.join(ROOT, 'js', 'mapkit', 'map.js'), 'utf8'),
    /setWorkerUrl\(new URL\('vendor\/maplibre\/maplibre-gl-csp-worker\.js', document\.baseURI\)\.href\)/,
    'and the engine is told where its worker is, absolutely');
});

// The CSP build is required: the standard one starts its worker from a blob:, which the page's own policy
// (index.html, Content-Security-Policy) does not allow - and loosening that policy for the whole app is not a
// trade worth making for one script.
test('the page keeps the policy the CSP build exists for', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const csp = /content="([^"]*script-src[^"]*)"/.exec(html);
  assert.ok(csp, 'the page sets a Content-Security-Policy');
  assert.equal(/blob:/.test(csp[1]), false, 'with no blob: in it, which is what the CSP build is for');
});
