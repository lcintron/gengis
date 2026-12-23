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

// A run narrowed to some titles (--grep) or to a shard cannot tell a stale entry from a case it left out, so it
// says so and checks nothing. A run of a few spec files is not narrowed in that sense: the check knows which files
// the run went through and only reads the entries of those.
const narrowed = config => String(config.grep) !== '/.*/' || !!config.grepInvert || !!config.shard;

module.exports = config => {
  const dir = outputDirOf(config);
  fs.rmSync(path.join(dir, 'pending-run.txt'), { force: true });
  return () => {
    if (!narrowed(config)) return checkPendingRun(dir);
    console.log('tests/e2e/pending.js: this run was narrowed to some of the cases by name, so none of the list was ' +
      'checked for entries that match nothing. Run the suite whole for that.');
  };
};
