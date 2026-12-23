// Shared ground for the service-worker specs (sw.spec.js, sw-installed.spec.js): the block on everything outside
// this machine, the wait for the worker to take the page over, what the caches hold, and the tile server as the base
// map. Both specs ask the same questions of the same app; only the name it is served under differs, and with it
// which branch of the worker runs (sw.js treats localhost as a development host).
'use strict';
const { LOCAL, still } = require('./app');
const { provider } = require('./tileserver');

// Nothing outside this machine is ever asked for, in every case of the spec that calls this: the block goes on
// before the app is opened, like guard(test), so no case can forget it. It is the context's own block and not the
// page's (blockOutside in support/app.js, which is a page's and takes a page): what a service worker fetches is the
// worker's own request, not the page's, and only a block on the context sees those - without it a case here would
// quietly go out to a real tile server. What it blocked is kept, so a case can show that a worker's own fetch was
// caught by it.
function blockOutsideEveryCase(test) {
  let blocked = [];
  test.beforeEach(async ({ page }) => {
    blocked = [];
    await page.context().route(url => !LOCAL.test(url.href), route => {
      blocked.push({ url: route.request().url(), byWorker: !!route.request().serviceWorker() });
      return route.abort();
    });
  });
  return () => blocked.slice();
}

// Every request the worker itself makes, from the mark onwards: what the app's own files cost it. A page asking for
// a file it is given from a cache makes no request of the worker's at all, so this is how "from the cache, not the
// network" is read - and it is a question only the context can answer (a page's own routes never see these).
function watchWorkerRequests(page) {
  const seen = [];
  page.context().on('request', r => { if (r.serviceWorker()) seen.push(r.url()); });
  return { mark: () => seen.length, since: at => seen.slice(at) };
}

// The page is the installed app: its worker has installed and taken the page over (sw.js claims its clients as soon
// as it activates), which is from when on the worker answers what the page asks for.
const controlled = page => page.waitForFunction(() => !!navigator.serviceWorker.controller);

// What a cache holds, asked without making one where there is none.
const cached = (page, name) => page.evaluate(n => caches.has(n)
  .then(has => (has ? caches.open(n).then(c => c.keys()).then(ks => ks.map(r => r.url)) : [])), name);
const cacheExists = (page, name) => page.evaluate(n => caches.has(n), name);
// What the page gets when it asks for an address: the status, or 0 where the request failed outright.
const statusOf = (page, url) => page.evaluate(u => fetch(u).then(r => r.status, () => 0), url);

// The suite's own tile server as the base map, with the map settled on it.
async function useServer(page, origin) {
  await page.evaluate(p => { MB.settings.providers = [p]; MB.saveSettings(); MB.setBasemap('custom:' + p.id); }, provider(origin));
  await page.waitForFunction(() => MB.state.basemap === 'custom:swtiles');
  await still(page);
}
// The address of the tile under the middle of the view: one the map has certainly asked for.
const tileNow = page => page.evaluate(() => {
  const v = MB.test.view(), t = MB.test.tileCover(v.lat, v.lng);
  return t ? MB.test.tileUrls(t.x, t.y)[0] : null;
});

// An offline area over the view, at a level the map is not showing, so its tiles can only come from the area.
const AREA = { name: 'Downloaded area', bounds: [[39.9, -100.2], [40.1, -99.8]], zMin: 10, zMax: 10 };
const download = page => page.evaluate(a => MB.offline.download(a).then(j => ({ done: j.done, failed: j.failed })), AREA);
const areaUrls = page => page.evaluate(() => Array.from(new Set(MB.offline.areaUrls(MB.offline.areas[0]) || [])));

// The cache this version of the app keeps its own files in (sw.js: VERSION + '-shell').
const shellCache = page => page.evaluate(() => 'gengis-' + MB.APP.version + '-shell');

module.exports = { blockOutsideEveryCase, watchWorkerRequests, controlled, cached, cacheExists, statusOf, useServer, tileNow, AREA, download, areaUrls, shellCache };
