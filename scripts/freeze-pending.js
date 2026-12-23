#!/usr/bin/env node
/* Freezes tests/e2e/pending.js - the cases of the browser suite the app cannot pass while the map engine is being
 * replaced - into tests/parity/pending-at-switch.json. Run once, in the commit that switches the engine, after the
 * whole suite has been run with the list empty and every failure has been put on the list with its area:
 *
 *   node scripts/freeze-pending.js
 *
 * It writes the file and prints the line to paste into tests/parity.test.js (PENDING_AT_SWITCH), which pins the
 * frozen file's digest. From then on the frozen copy is never edited again and the current list must stay a subset
 * of it, so a case that passed at the switch can never be parked later. Both files are deleted when the port is
 * complete, together with the test that reads them.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tests', 'parity', 'pending-at-switch.json');
const { AREAS, ENTRIES } = require(path.join(ROOT, 'tests', 'e2e', 'pending.js'));

if (fs.existsSync(OUT)) {
  console.error('tests/parity/pending-at-switch.json is already there, and is frozen: it is written once, at the ' +
    'switch commit, and never edited again. Delete it only if the switch itself is being redone.');
  process.exit(1);
}
if (!ENTRIES.length) {
  console.error('tests/e2e/pending.js is empty: there is nothing to freeze. Fill it from a whole run of the suite ' +
    'first, or leave both files out until the switch.');
  process.exit(1);
}

// Each entry as data: a title is kept as it is, a pattern as its source and flags, so that the frozen copy can be
// read and compared without running any of the suite's code.
const entry = ([spec, match, area]) => (match instanceof RegExp
  ? { spec, kind: 'pattern', match: match.source, flags: match.flags, area }
  : { spec, kind: 'title', match: String(match), area });

const frozen = {
  _note: [
    'The cases of the browser suite that did not pass at the commit which switched the map engine, with the area of',
    'the app each is waiting for. Written once by scripts/freeze-pending.js and never edited again: tests/e2e/',
    'pending.js must stay a subset of this list, so a case that passed at the switch can never be parked later.',
    'tests/parity.test.js pins this file\'s digest. Deleted, with tests/e2e/pending.js, when the port is complete.'
  ],
  areas: AREAS.slice(),
  entries: ENTRIES.map(entry)
};
const text = JSON.stringify(frozen, null, 2) + '\n';
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, text);

// The digest is taken as tests/parity.test.js takes it: line endings out first, so a checkout with CRLF is the same
// file as one with LF.
const digest = crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
console.log(`tests/parity/pending-at-switch.json written: ${frozen.entries.length} entries, ` +
  `${new Set(ENTRIES.map(e => e[2])).size} areas.`);
console.log('Paste this into tests/parity.test.js, in the same commit:\n');
console.log(`const PENDING_AT_SWITCH = '${digest}';`);
