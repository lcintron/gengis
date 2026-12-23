// The performance baseline (tests/perf). Run with: npm run perf
//
// Apart from the test suite on purpose: it measures rather than checks, it takes a few minutes, and a number from a
// build machine means nothing. It is run by hand on one computer, before and after the map library changes, and the
// run kept beside it (tests/perf/baseline/) is what the next engine's numbers are read against.
//
// The browser, the window, the pixel density and the server are the end-to-end suite's own (playwright.config.js), so
// that both are measured through the same window - and so that only one file says which port the app is served from.
// What is not taken from it is anything that watches the run: a trace, a video or a screenshot is work the browser
// does while the frames are being counted, and recording one makes the numbers its own (a traced run measured the
// wheel zoom at four times the untraced one).
'use strict';
const { defineConfig } = require('@playwright/test');
const e2e = require('./playwright.config.js');

module.exports = defineConfig({
  testDir: 'tests/perf',
  timeout: 300000, // each case warms up and then runs its scenario three times
  fullyParallel: false,
  workers: 1,      // nothing else may run on this machine's CPU while a frame time is being measured
  retries: 0,      // a slow run is a number, not a failure to be retried
  reporter: 'list',
  use: Object.assign({}, e2e.use, { trace: 'off', video: 'off', screenshot: 'off' }),
  projects: [{ name: 'perf', use: Object.assign({}, (e2e.projects.find(p => p.name === 'chromium') || {}).use) }],
  webServer: e2e.webServer
});
