// The fixture projects, for the tests that use them (tests/e2e/fixtures.spec.js, tests/parity.test.js).
//
// `canonical`: a hand-written project under src/ and, beside it, the .gengis file the app saves after loading it.
// Loading that file and saving it again must give the same project back - the same keys with the same values
// throughout, but for the time it was saved and the version that saved it, which are left out of the comparison
// (the files themselves are checked against a digest in tests/parity.test.js, which is what keeps them the files
// somebody read). A project a user saved today must still open, and still save back, after the map library is
// replaced.
//
// `migrations`: an older file (.in.json) and the file the app saves after opening it (.expected.gengis).
//
// The .gengis files are generated (GENGIS_UPDATE_FIXTURES=1 npx playwright test tiles.spec.js fixtures.spec.js) and
// then read and committed, so what changed is reviewed by eye. tests/parity.test.js holds a digest of each of them,
// so regenerating one means changing that test in the same commit - which is where the reviewing happens.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CANONICAL = ['shapes', 'markers-text', 'images-ink', 'settings'];
const MIGRATIONS = ['sparse', 'schema1'];

const readJson = f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));

module.exports = {
  dir: DIR,
  canonical: CANONICAL,
  migrations: MIGRATIONS,
  // The hand-written project a canonical fixture is built from.
  source: name => require(path.join(DIR, 'src', name + '.js')),
  // The file the app saves for a fixture (missing until it has been generated).
  saved: name => readJson(name + (CANONICAL.includes(name) ? '.gengis' : '.expected.gengis')),
  savedPath: name => path.join(DIR, name + (CANONICAL.includes(name) ? '.gengis' : '.expected.gengis')),
  // The older file a migration fixture starts from.
  input: name => readJson(name + '.in.json'),
  // Every project file the fixtures hold, by name.
  all: () => CANONICAL.concat(MIGRATIONS)
};
