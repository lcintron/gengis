/* GenGIS service worker: offline app shell + cached map tiles */
const VERSION = 'gengis-0.21.4'; // app version; bump via scripts/release.js
const OFFLINE_CACHE = 'map-builder-offline'; // filled by the app's "Download area" feature; never trimmed or versioned
const SHELL_CACHE = VERSION + '-shell';
const TILE_CACHE = 'map-builder-tiles'; // not versioned: cached tiles survive app updates
const STAMP_CACHE = 'map-builder-tile-stamps'; // when each tile was fetched (opaque responses expose no Date header)
const TILE_MAX_AGE = 7 * 24 * 3600 * 1000; // re-fetch a cached tile only after this long
const MAX_TILES = 6000;

const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './css/app.css',
  './js/mapkit/class.js', './js/mapkit/geo.js', './js/mapkit/model.js', './js/mapkit/control.js', './js/mapkit/map.js', './js/mapkit/html.js', './js/mapkit/picture.js', './js/mapkit/basemap.js', './js/mapkit/terrain.js', './js/mapkit/draw.js',
  './js/util.js', './js/native.js', './js/store.js', './js/features.js', './js/fillpatterns.js', './js/tools.js', './js/ink.js', './js/scaletool.js', './js/geometry.js', './js/edit/core.js', './js/edit/handles.js', './js/edit/text.js', './js/edit/draw.js', './js/search.js', './js/storage.js', './js/projectstore.js', './js/desktopfiles.js', './js/browserfiles.js', './js/oauth.js', './js/cloud-onedrive.js', './js/cloud-gdrive.js', './js/cloudsync.js', './js/cloudui.js',
  './js/scale.js', './js/clock.js', './js/settings.js', './js/mapsources.js', './js/contextmenu.js', './js/presenter.js', './js/cast.js', './js/datalayers.js', './js/frequencies.js', './js/adsb.js', './js/declination.js', './js/shapes.js', './js/icons.js', './js/grids.js', './js/mgrs.js', './js/ais.js', './js/mavlink.js', './js/tracklogs.js', './js/mavlogs.js', './js/betaflight.js', './js/importstyle.js', './js/attrtable.js', './js/fileimports.js', './js/cot.js', './js/tak.js', './js/places.js', './js/locate.js', './js/compass.js', './js/project.js', './js/offline.js', './js/busy.js', './js/tiles.js', './js/elevation.js', './js/elevstore.js', './js/terrainui.js', './js/export.js', './js/ui.js', './js/testhooks.js', './js/app.js',
  './data/places.js', './data/icons.js',
  './vendor/maplibre/maplibre-gl-csp.js', './vendor/maplibre/maplibre-gl-csp-worker.js', './vendor/maplibre/maplibre-gl.css',
  './vendor/polygon-clipping/polygon-clipping.umd.min.js',
  './vendor/html-to-image/html-to-image.js',
  './icons/icon.svg', './icons/logo.svg', './icons/logo-on-dark.svg', './icons/favicon.ico', './icons/favicon-32.png',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-192-maskable.png', './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png', './icons/splash-wordmark.png'
];

const TILE_HOSTS = /(^|\.)(tile\.openstreetmap\.org|tile\.openstreetmap\.fr|opentopomap\.org|basemaps\.cartocdn\.com|arcgisonline\.com|tile-cyclosm\.openstreetmap\.fr)$/;

// On a development host the shell is fetched from the network first so edits show up at once. Anywhere else the
// installed version's files come straight from its cache: start-up then never waits for the network, and a new
// release replaces them as a set when its service worker (a changed VERSION) installs.
const DEV = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);

self.addEventListener('install', e => {
  // 'reload' bypasses the HTTP cache: a new version must not be built from files the browser cached for the old one
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

async function migrateOldTileCaches(keys) {
  // Earlier versions kept tiles in "<version>-tiles"; carry them over so an update never empties the cache.
  const dest = await caches.open(TILE_CACHE);
  const stamps = await caches.open(STAMP_CACHE);
  for (const k of keys.filter(k => /-tiles$/.test(k) && k !== TILE_CACHE)) {
    try {
      const old = await caches.open(k);
      const reqs = await old.keys();
      for (const req of reqs) {
        if (await dest.match(req.url)) continue;
        const res = await old.match(req);
        if (res) { await dest.put(req.url, res); await stamps.put(req.url, new Response(String(Date.now()))); }
      }
    } catch (err) { /* best effort */ }
    await caches.delete(k);
  }
}

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(async keys => {
      await migrateOldTileCaches(keys);
      const keep = [SHELL_CACHE, TILE_CACHE, OFFLINE_CACHE, STAMP_CACHE];
      await Promise.all(keys.filter(k => !keep.includes(k) && !/-tiles$/.test(k)).map(k => caches.delete(k)));
      trimTiles().catch(() => {}); // the cap's backstop: a worker can stop before its idle trim runs (not awaited)
    }).then(() => self.clients.claim())
  );
});

// The tile path is hot (every tile on screen passes through it), so it does as little as it can: the offline-area
// cache is only looked in when it exists (checked every few seconds), a tile's fetch time travels in its own stored
// headers (one lookup on a hit, one write on a miss), only tiles shown on the map are kept (an <img>: not the app's
// own preloads or area downloads, which the HTTP cache or the offline-area cache hold), and the cache is trimmed on
// an idle timer after many writes, never during a fetch. Caches are opened per request, not kept open: a cache the
// browser clears or evicts would leave a kept handle writing into nothing, and opening one costs a fraction of a ms.
const cacheOf = name => caches.open(name);
let offlineKnown = { has: false, at: 0 };
async function hasOfflineAreas() {
  if (Date.now() - offlineKnown.at > 5000) offlineKnown = { has: await caches.has(OFFLINE_CACHE), at: Date.now() };
  return offlineKnown.has;
}
let putCount = 0, trimTimer = null;
function trimSoon() {
  if (++putCount < 300 || trimTimer) return;
  trimTimer = setTimeout(() => { trimTimer = null; putCount = 0; trimTiles().catch(() => {}); }, 15000);
}
async function trimTiles() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) {
    const remove = keys.slice(0, keys.length - MAX_TILES);
    const stamps = await caches.open(STAMP_CACHE);
    await Promise.all(remove.map(k => Promise.all([cache.delete(k), stamps.delete(k.url)])));
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    const fromNetwork = () => fetch(req).then(res => {
      // (a page address with parameters, such as a sign-in coming back with its code, is never kept)
      if (res && res.ok && !(req.mode === 'navigate' && url.search)) caches.open(SHELL_CACHE).then(c => c.put(req, res.clone()));
      return res;
    });
    if (DEV) {
      // App shell, development: network first, cache as offline fallback.
      e.respondWith(fromNetwork().catch(() => caches.match(req).then(c => c || caches.match('./index.html'))));
    } else {
      // App shell, installed: this version's cache first; the network only for a file that is not part of the shell.
      // A page address may carry parameters (?q=, ?lat=...), which are not part of the cached entry.
      e.respondWith(caches.open(SHELL_CACHE)
        .then(c => c.match(req, { ignoreSearch: req.mode === 'navigate' }))
        .then(hit => hit || fromNetwork().catch(() => caches.match('./index.html'))));
    }
    return;
  }

  if (url.origin !== location.origin && /\.(png|jpe?g|webp|pbf)(\?|$)/i.test(url.pathname + url.search) || TILE_HOSTS.test(url.hostname) || /\/tile\/|\/tiles\/|\/wms/i.test(url.pathname)) {
    // Tiles: offline areas first (deliberately downloaded, never refetched), then the rolling tile cache served
    // immediately while a background fetch refreshes it (stale-while-revalidate), then the network.
    const keep = req.destination === 'image'; // a tile on the map (preloads and area downloads come from fetch())
    e.respondWith((async () => {
      if (await hasOfflineAreas()) {
        // Looked in without being opened: opening a cache creates it, and the answer above is a few seconds old, so
        // a tile drawn just after the app deleted that cache (its last area, or the clean-up at start-up) would make
        // it again - empty - and every tile from then on would be looked up in an empty cache.
        const pinned = await caches.match(req.url, { cacheName: OFFLINE_CACHE });
        if (pinned) return pinned;
      }
      const cache = await cacheOf(TILE_CACHE);
      const cached = await cache.match(req);
      const refresh = () => fetch(req).then(res => {
        if (keep && res && (res.ok || res.type === 'opaque')) {
          const now = Date.now();
          if (res.type === 'opaque') { // no headers to carry the time: the separate stamp, as before
            cache.put(req, res.clone());
            cacheOf(STAMP_CACHE).then(c => c.put(req.url, new Response(String(now))));
          } else {
            const copy = res.clone();
            copy.blob().then(body => {
              const h = new Headers(copy.headers); h.set('X-MB-Fetched', String(now));
              return cache.put(req, new Response(body, { status: copy.status, statusText: copy.statusText, headers: h }));
            }).catch(() => {});
          }
          trimSoon();
        }
        return res;
      });
      if (cached) {
        // Serve from cache; go to the network only when the stored copy is older than TILE_MAX_AGE.
        let fetchedAt = +(cached.headers.get('X-MB-Fetched') || 0);
        if (!fetchedAt) { // an entry stored before the time travelled with it (or an opaque one): its stamp
          const st = await (await cacheOf(STAMP_CACHE)).match(req.url);
          fetchedAt = st ? +(await st.text()) : 0;
          if (!fetchedAt) { fetchedAt = Date.now(); e.waitUntil(cacheOf(STAMP_CACHE).then(c => c.put(req.url, new Response(String(fetchedAt))))); }
        }
        if (Date.now() - fetchedAt > TILE_MAX_AGE) e.waitUntil(refresh().catch(() => {}));
        return cached;
      }
      try { return await refresh(); } catch (err) { return new Response('', { status: 504, statusText: 'offline' }); }
    })());
    return;
  }
  // Everything else (geocoder, Overpass): network only.
});
