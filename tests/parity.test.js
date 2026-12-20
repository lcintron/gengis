'use strict';
// The parity suite's own rules (no browser needed). The end-to-end specs under tests/e2e/ are what proves the app
// still behaves after the map library is replaced, so not one of them may name that library: they ask the app and
// its test hooks (js/testhooks.js) instead. A spec that reaches for a library class, selector or event would have to
// be rewritten with the engine, and would then prove nothing about the move.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const E2E = path.join(ROOT, 'tests', 'e2e');

function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p)); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// What the move away from Leaflet takes with it: its own classes and markup, the drawing plugin's, and the globals
// and private members only it has.
const FORBIDDEN = [
  [/leaflet-/, 'a leaflet-* class'],
  [/\bpm-/, 'a pm-* class'],
  [/\.pm\b/, 'the drawing plugin on a layer (.pm)'],
  [/pm:/, 'a pm: event'],
  [/cursor-marker/, 'the draw cursor\'s own class'],
  [/marker-icon/, 'the marker icon\'s own class'],
  [/\bL\.[A-Za-z]/, 'the library global (L.)'],
  [/MB\.map\._/, 'a private member of the map'],
  [/MB\.baseLayer/, 'the base layer object']
];

test('no end-to-end spec names the map library: only ids, data-* attributes and the app\'s own classes', () => {
  const files = filesUnder(E2E);
  assert.ok(files.length >= 5, 'the specs were found');
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const [re, what] of FORBIDDEN) {
        assert.ok(!re.test(line), `${rel}:${i + 1} names ${what}; ask the app or MB.test instead\n  ${line.trim()}`);
      }
    });
  }
});
