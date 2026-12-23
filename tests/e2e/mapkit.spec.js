// The map kit, against the engine the app is running on now: every value type and every accessor the app's code
// asks for, answered by both and compared input for input (MB.test.kitAgrees, js/testhooks.js). While the two
// agree, the kit can take the engine's place without the app's own code noticing. (Run with: npm run e2e)
//
// TEMPORARY. This file and the hook behind it are deleted in the commit that puts the kit in the engine's place:
// there is then only one answer to each question and nothing left to compare.
'use strict';
const { test, expect } = require('@playwright/test');
const { guard, start } = require('./support/app');

guard(test);

test('the map kit answers what the engine answers, for every value and every accessor the app asks for', async ({ page }) => {
  await start(page);
  const mismatches = await page.evaluate(() => MB.test.kitAgrees());
  expect(mismatches).toEqual([]);
});
