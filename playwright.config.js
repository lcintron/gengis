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
    // WebGL in software, so a map that draws with it works on a build machine with no graphics card
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }
  },
  projects: [
    // (the spec files are matched by their whole name, so "mobile.spec.js" never catches "car-mobile.spec.js")
    { name: 'chromium', use: desktop, testIgnore: [/[\\/]mobile\.spec\.js$/, /[\\/]sw\.spec\.js$/] },
    { name: 'mobile', use: phone, testMatch: /[\\/]mobile\.spec\.js$/ },
    // the service worker is what these test: the page is the installed app, not the files as they are now
    { name: 'sw', use: Object.assign({}, desktop, { serviceWorkers: 'allow' }), testMatch: /[\\/]sw\.spec\.js$/ },
    // the tile addresses again on a high-density screen (@2x tiles)
    { name: 'dpr2', use: Object.assign({}, desktop, { deviceScaleFactor: 2 }), testMatch: /[\\/]tiles\.spec\.js$/ }
  ],
  webServer: {
    command: 'node serve.js 8080',
    url: 'http://localhost:8080',
    reuseExistingServer: !process.env.CI,
    timeout: 30000
  }
});
