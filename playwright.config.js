// End-to-end tests: the real app in a real browser (Playwright). Run with: npm run e2e
//
// Needs Playwright's Chromium once:  npx playwright install chromium
// (or use a browser already on the computer:  GENGIS_E2E_CHANNEL=msedge npm run e2e   - or "chrome")
//
// Not part of `npm test` (which needs no browser). The app is served by serve.js on port 8080, started here.
//
// The specs name no map library (tests/parity.test.js keeps them to that), so the same suite runs against the next
// one: the window, the pixel density, the language and the clock are pinned here so that geometry and formatting mean
// the same in every run.
'use strict';
const { defineConfig, devices } = require('@playwright/test');

const channel = process.env.GENGIS_E2E_CHANNEL || undefined;
// The desktop browser, with the viewport and pixel density left to `use` below (each project sets its own).
const desktop = Object.assign({}, devices['Desktop Chrome'], channel ? { channel } : {});
delete desktop.viewport;
delete desktop.deviceScaleFactor;
const phone = Object.assign({}, devices['Pixel 7'], channel ? { channel } : {});

// WebGL in software, so a map that draws with it works on a build machine with no graphics card.
const ARGS = ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

// The app under a name that is not localhost, which is the only way the installed branch of the service worker runs
// (sw.js serves the shell from the network first on localhost, from its own cache anywhere else). The name says
// nothing about this project or this app: a browser may ask a service of its own about an address it is sent to, and
// the one thing such a service must never be handed is a name that means something.
// Two switches, both the browser's own - the app is served as it always is:
// - the name is resolved to this machine inside the browser (".test" is reserved for exactly this and resolves
//   nowhere on the internet, but the resolver switch means it is never even looked up);
// - the origin is treated as secure, because a service worker only installs on one.
const INSTALLED = 'http://app.test:8080';
const INSTALLED_ARGS = ARGS.concat([
  '--host-resolver-rules=MAP *.test 127.0.0.1',
  '--unsafely-treat-insecure-origin-as-secure=' + INSTALLED
]);
// And everything that is not this machine goes to a proxy that connects to nothing and writes down what it was asked
// for (tests/e2e/support/noproxy.js), so that a request the browser itself makes - which no route on a page or a
// context can ever see - cannot leave, and cannot pass unnoticed either. The app's own hosts go straight out.
// A browser sent to an address that is not localhost may hand that address to a service of its own to be checked
// (Edge's SmartScreen does, which is why the host here says nothing about this app or this project). Behind this
// proxy, measured both ways, this Edge asks for no such service at all; what it does ask for at start-up, on any
// address, is one service of its own, and the proxy refuses that like everything else. A switch to turn SmartScreen
// off was tried and dropped: any --disable-features of ours replaces the list Playwright disables by default, and
// that cost more traffic than it saved (Edge then asked for a search service as well). If the proxy is ever taken
// out of this project, that switch has to come back in its place.
const NO_PROXY_PORT = 8139;
const NO_PROXY = { server: 'http://127.0.0.1:' + NO_PROXY_PORT, bypass: 'localhost,127.0.0.1,*.test' };

module.exports = defineConfig({
  testDir: 'tests/e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1, // one page at a time: the tests share the server, and each has its own browser storage
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0, // a flake on the build machine is retried with a trace; here it is a failure
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:8080',
    serviceWorkers: 'block', // the page under test is the files as they are now, never a cached copy
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    launchOptions: { args: ARGS }
  },
  projects: [
    // (the spec files are matched by their whole name, so "mobile.spec.js" never catches "car-mobile.spec.js")
    { name: 'chromium', use: desktop, testIgnore: [/[\\/]mobile\.spec\.js$/, /[\\/]sw(-installed)?\.spec\.js$/] },
    { name: 'mobile', use: phone, testMatch: /[\\/]mobile\.spec\.js$/ },
    // the service worker is what these test: the page is the installed app, not the files as they are now
    { name: 'sw', use: Object.assign({}, desktop, { serviceWorkers: 'allow' }), testMatch: /[\\/]sw\.spec\.js$/ },
    // the same worker's installed branch, which only a host that is not localhost ever runs
    { name: 'sw-installed', testMatch: /[\\/]sw-installed\.spec\.js$/,
      use: Object.assign({}, desktop, { serviceWorkers: 'allow', baseURL: INSTALLED, proxy: NO_PROXY, launchOptions: { args: INSTALLED_ARGS } }) },
    // the tile addresses again on a high-density screen (@2x tiles)
    { name: 'dpr2', use: Object.assign({}, desktop, { deviceScaleFactor: 2 }), testMatch: /[\\/]tiles\.spec\.js$/ }
  ],
  webServer: [
    {
      command: 'node serve.js 8080',
      url: 'http://localhost:8080',
      reuseExistingServer: !process.env.CI,
      timeout: 30000
    },
    {
      // The proxy that goes nowhere (above). It is started for every run: it costs nothing until a browser is told
      // to use it, and the sw-installed project reads what it was asked for.
      command: `node tests/e2e/support/noproxy.js ${NO_PROXY_PORT} ${new URL(INSTALLED).hostname}`,
      url: 'http://127.0.0.1:' + NO_PROXY_PORT + '/__asked',
      reuseExistingServer: !process.env.CI,
      timeout: 30000
    }
  ]
});
