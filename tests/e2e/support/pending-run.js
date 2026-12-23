// The whole run's half of the pending list (tests/e2e/pending.js): Playwright's global setup, which clears what the
// last run wrote down and hands back the check to run when every project has finished. It is the only place that
// sees the whole run, and a stale entry can only be told from the whole run: each project runs its own few spec
// files, so an entry that matched nothing in one of them means nothing on its own.
'use strict';
const fs = require('fs');
const path = require('path');
const { checkPendingRun } = require('./app');
const PENDING = require('../pending');

// Every project of this config writes to the same output directory; the first one's is the run's.
const outputDirOf = config => (config.projects[0] && config.projects[0].outputDir) ||
  path.join(config.rootDir, 'test-results');

// A run that leaves cases out cannot tell a stale entry from a case it did not run, so it says so and checks
// nothing. A run of whole spec files is not that: the check works per spec file and only reads the entries of the
// files the run went through (tests/e2e/support/app.js), so naming files, or a project, leaves it working.
//
// Which switches leave cases out is read off the command line. That is where it has to be read: what Playwright
// hands a global setup is the configuration, and --grep, --grep-invert, --test-list and a "file:line" filter are not
// in it (a run with --grep still reports grep=/.*/). The other way round - narrowing written into the configuration,
// by grep, by grepInvert, or by leaving a spec file out of every project - is refused outright by
// tests/parity.test.js. And a run that stopped part-way, which no switch announces, is caught below by counting what
// reported against what the spec file declares. Between the three there is nothing left that quietly leaves a case
// out of this check.
//
// --repeat-each, --workers, --retries, --project and a plain file name are not on this list: none of them leaves a
// case out of a spec file.
const LEAVES_CASES_OUT = new RegExp('^(--grep|--grep-invert|--test-list|--test-list-invert|--shard|--last-failed' +
  '|--only-changed|--only-failed|--max-failures|--global-timeout)(=|$)');
const SHORT = /^-[gGx]/; // -g and -G, with their value apart or stuck to them, and -x (stop at the first failure)
const AT_A_LINE = /:\d+(:\d+)?$/; // playwright test tests/e2e/draw.spec.js:662
function leftCasesOut(argv, config) {
  const said = argv.filter(a => LEAVES_CASES_OUT.test(a) || SHORT.test(a) || AT_A_LINE.test(a));
  if (String(config.grep) !== '/.*/') said.push('grep in the configuration');
  if (config.grepInvert) said.push('grepInvert in the configuration');
  if (config.shard) said.push('a shard');
  return said;
}

// A run can also stop part-way with nothing on the command line to say so: --max-failures reached, a worker lost, a
// person pressing Ctrl+C. Playwright tells a global teardown nothing about how the run went - the function it hands
// back is called with no arguments, .last-run.json is written after it, and a case that fails as the audit expects
// leaves the same traces in the output directory as one that fails for real - so the question is put to the record
// instead: did every case a spec file declares report? A file whose cases are not a plain list of `test(...)` calls
// cannot be counted from its source (fixtures.spec.js makes a pair per fixture in a loop), and is left as it was:
// for those, the switches above are the whole of the guard.
function declaredCases(file) {
  let src;
  try { src = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  if (/^[ \t]+test\s*\(/m.test(src) || /^\s*test\s*\.\s*describe\s*\(/m.test(src)) return null;
  return (src.match(/^test\s*\(/gm) || []).length || null;
}

// The spec files the record says the run went into but did not finish, taken out of it: the check reads a file it
// finds in the record as a file the run went through (tests/e2e/support/app.js), which holds only while every case
// of that file reported. What is left is what the run really covered, so the entries of the rest are reported as
// not checked instead of being called stale. (The matches stay: a case that ran and matched is matched.)
function dropFilesLeftHalfDone(record, e2e) {
  if (!fs.existsSync(record)) return [];
  const lines = fs.readFileSync(record, 'utf8').split('\n').filter(Boolean);
  const reported = new Map();
  for (const line of lines) {
    if (line.startsWith('ran ')) reported.set(line.slice(4), (reported.get(line.slice(4)) || 0) + 1);
  }
  const halfDone = [];
  for (const [spec, ran] of reported) {
    const declared = declaredCases(path.join(e2e, spec));
    if (declared !== null && ran < declared) halfDone.push(spec);
  }
  if (halfDone.length) {
    fs.writeFileSync(record, lines.filter(l => !(l.startsWith('ran ') && halfDone.includes(l.slice(4)))).join('\n') + '\n');
  }
  return halfDone;
}

module.exports = config => {
  const dir = outputDirOf(config);
  const record = path.join(dir, 'pending-run.txt');
  fs.rmSync(record, { force: true });
  return () => {
    if (!PENDING.ENTRIES.length) return; // nothing is listed: nothing to check, and nothing to say about it
    const left = leftCasesOut(process.argv.slice(2), config);
    if (left.length) {
      return console.log('tests/e2e/pending.js: this run left cases out (' + left.join(', ') + '), so the list was ' +
        'not read for entries that match nothing. Run whole spec files for that.');
    }
    const halfDone = dropFilesLeftHalfDone(record, path.join(__dirname, '..'));
    if (halfDone.length) {
      console.log('tests/e2e/pending.js: ' + halfDone.join(', ') + ' did not report every case it holds, so this ' +
        'run says nothing about the entries that name ' + (halfDone.length === 1 ? 'it' : 'them') + '.');
    }
    checkPendingRun(dir);
  };
};
