// The whole run's half of the pending list (tests/e2e/pending.js): Playwright's global setup, which clears what the
// last run wrote down and hands back the check to run when every project has finished. It is the only place that
// sees the whole run, and a stale entry can only be told from the whole run: each project runs its own few spec
// files, so an entry that matched nothing in one of them means nothing on its own.
'use strict';
const fs = require('fs');
const path = require('path');
const { checkPendingRun } = require('./app');

// Every project of this config writes to the same output directory; the first one's is the run's.
const outputDirOf = config => (config.projects[0] && config.projects[0].outputDir) ||
  path.join(config.rootDir, 'test-results');

// A run that leaves cases out cannot tell a stale entry from a case it did not run, so it says so and checks
// nothing. A run of whole spec files is not that: the check works per spec file and only reads the entries of the
// files the run went through (tests/e2e/support/app.js), so naming files, or a project, leaves it working.
//
// Which switches leave cases out is read off the command line. That is where it has to be read: what Playwright
// hands a global setup is the configuration, and --grep, --grep-invert and a "file:line" filter are not in it (a run
// with --grep still reports grep=/.*/). The other way round - narrowing written into the configuration, by grep, by
// grepInvert, or by leaving a spec file out of every project - is refused outright by tests/parity.test.js. Between
// the two there is no way to narrow a run that this check cannot see, which is why the command line is read here
// rather than counting cases: the record can say which cases ran, but nothing inside a narrowed run can say how many
// the spec has, so a count could never tell a case that was filtered out from one that is gone.
//
// --repeat-each, --workers, --retries and a plain file name are not on this list: they do not leave a case out.
const LEAVES_CASES_OUT = /^(--grep|--grep-invert|-g|--shard|--last-failed|--only-changed|--only-failed)(=|$)/;
const AT_A_LINE = /:\d+(:\d+)?$/; // playwright test tests/e2e/draw.spec.js:662
function narrowedBy(argv, config) {
  const said = argv.filter(a => LEAVES_CASES_OUT.test(a) || AT_A_LINE.test(a));
  if (String(config.grep) !== '/.*/') said.push('grep in the configuration');
  if (config.grepInvert) said.push('grepInvert in the configuration');
  if (config.shard) said.push('a shard');
  return said;
}

module.exports = config => {
  const dir = outputDirOf(config);
  fs.rmSync(path.join(dir, 'pending-run.txt'), { force: true });
  return () => {
    const narrowed = narrowedBy(process.argv.slice(2), config);
    if (!narrowed.length) return checkPendingRun(dir);
    console.log('tests/e2e/pending.js: this run left cases out (' + narrowed.join(', ') + '), so the list was not ' +
      'read for entries that match nothing. Run whole spec files for that.');
  };
};
