/* GenGIS - bootstrap */
(function (MB) {
  'use strict';

  // The splash covers start-up only. It is always taken down, also when start-up fails, so an error cannot leave
  // the app hidden behind it.
  function hideSplash() {
    const splash = document.getElementById('splash');
    if (splash) setTimeout(() => { splash.classList.add('hide'); setTimeout(() => splash.remove(), 400); }, 150);
  }

  // The splash stays up until the saved project has been read from the database (3 s at most), so nothing can be
  // edited in a project that is about to be replaced by its newer saved copy.
  function init() {
    try { start(); } finally {
      const settled = MB.projects && MB.projects.started ? MB.projects.started.catch(() => {}) : Promise.resolve();
      Promise.race([settled, new Promise(r => setTimeout(r, 3000))]).then(hideSplash);
    }
  }

  // A new release installs in the background while the page keeps running the version it loaded. Say so once it
  // has taken over; the project is saved continuously, so reloading loses nothing.
  function watchForUpdate() {
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller; // the very first install also takes control: that is not an update
    sw.addEventListener('controllerchange', () => {
      if (hadController) MB.swUpdated = true; // a newer version took over (About → Check for updates reads it)
      if (!hadController || document.getElementById('mb-update')) return;
      const el = document.createElement('div');
      el.id = 'mb-update';
      el.setAttribute('role', 'status');
      el.innerHTML = '<span>A new version of GenGIS is ready.</span><button type="button" class="btn small primary with-icon">' + MB.ICON.update + 'Reload</button>' + MB.iconBtn('close', 'Later');
      el.querySelector('.primary').addEventListener('click', () => { MB.projects.flush().finally(() => location.reload()); }); // saved first, also a large project
      el.querySelector('.icon-btn').addEventListener('click', () => el.remove());
      document.body.appendChild(el);
    });
  }

  // Without WebGL there is no map at all: the engine cannot start. The app says so in the map's own box rather than
  // showing an empty one, and start-up goes no further - but the splash still comes down (init above), so the page
  // is never left hidden behind it.
  function noMapMessage(e) {
    const map = document.getElementById('map');
    if (!map) return;
    map.classList.add('mb-no-map');
    map.innerHTML = '<div class="mb-no-map-box" role="alert">' + MB.ICON.warn +
      '<h2>This device cannot draw the map</h2>' +
      '<p>GenGIS draws its map with WebGL, which this browser or this device does not offer. ' +
      'Everything else needs it too, so there is nothing to show.</p>' +
      '<p class="note">Try another browser, or switch hardware acceleration on in this one\'s settings.</p></div>';
    console.warn('The map engine could not start', e);
  }

  function start() {
    try {
      MB.map = L.map('map', {
        center: [40.7128, -74.006], zoom: 13,
        // The wheel and the pinch settle on quarter levels (tiles exist at whole levels only: a quarter level shows
        // the nearest whole one scaled, nothing more to load), so one wheel notch is a quarter level. The buttons,
        // the keyboard and a double-click step a whole level (zoomDelta).
        zoomSnap: MB.ZOOM_STEP, zoomDelta: 1,
        worldCopyJump: true, doubleClickZoom: true
      });
    } catch (e) { noMapMessage(e); return; }
    L.control.zoom({ position: 'topright' }).addTo(MB.map);
    // The map data's credits only: the map library is credited with the other libraries (About, README, its own LICENSE).
    L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(MB.map);
    // What the end-to-end tests find the map by, so no test names the map library (js/testhooks.js).
    MB.map.getContainer().dataset.mbEngine = 'maplibre';

    // What this build has ported (js/mapkit/pending.js). An area that is not ported starts nothing at all, and
    // js/ui.js disables its tools and panels with the reason: nothing half-works, and nothing writes data it could
    // not read.
    const ported = area => !MB.pending.has(area);

    if (MB.cloud) MB.cloud.takeRedirect(); // a cloud sign-in coming back: its code leaves the address before anything reads it
    MB.loadSettings();
    MB.applyTileFade();
    MB.setBasemap(MB.state.basemap); // the default until the autosaved project says otherwise

    // The editor (js/edit/): whichever of its parts are there. Each is whole or absent, never half (the area is on
    // the unported list until the last of them lands).
    ['handles', 'text', 'draw'].forEach(k => MB.edit[k] && MB.edit[k].init && MB.edit[k].init());

    MB.measure.init();
    MB.tools.init();
    MB.ink.init();
    // Moving, resizing and turning what is already there, and the snap indicator they show. (The area is still on
    // the unported list for the rest of the editor - js/mapkit/pending.js - but each tool that is there is whole.)
    MB.scaler.init();
    MB.geometry.init();

    // restore previous session or start fresh
    if (!MB.loadAutosave()) {
      MB.state.projectId = MB.uid(); // a project of its own from the start
      MB.createLayer('Layer 1');
      MB.resetHistory();
    }
    MB.map.on('moveend', () => MB.autosave('view'));

    MB.ui.init();
    MB.shapes.init();  // the preset shapes and the rectangle's modes, on the toolbar's two menu buttons
    MB.icons.init();   // the icon picker places a marker, which needs no drawing tool
    MB.projects.start() // the saved copy in the database, if newer; saving starts once it has settled
      // then cloud sync (once the open project is settled) - but never while anything is on the unported list: a
      // build with gaps must not send a project to an account that released installs share (js/cloudui.js says so)
      .then(() => MB.cloud && MB.pending.syncAllowed() && MB.cloud.init()).catch(e => console.warn('Cloud sync', e));
    if (MB.cloudUI) MB.cloudUI.init();
    if (ported('data')) {
      MB.data.init();
      MB.imports.init(); // KML, GeoJSON and shapefiles kept on this device (after the data's panes)
      MB.declination.init();
      MB.adsb.init();
      MB.ais.init();
      MB.mavlink.init();
    }
    if (ported('markers')) MB.places.init();
    // My location draws a dot and a ring of its accuracy as well as the heading beam, and the first two are drawn
    // objects: the whole feature waits for both areas rather than appearing without its dot.
    if (ported('markers') && ported('shapes')) MB.locate.init();
    if (ported('shapes')) {
      MB.grids.init();
      MB.mgrs.init();
    }
    // Offline areas and the elevation readout work through the app's own tile addresses (js/tiles.js) and the
    // service worker, not through the engine, so they start as they always have.
    MB.offline.init();
    MB.elevation.init();
    MB.on('offline', () => MB.offline.renderSection());
    MB.busy.init();
    MB.tilePrefetch.init();
    if (ported('data')) {
      MB.data.applyState();
      MB.data.renderPanel();
      MB.on('data', () => { MB.data.renderPanelSoon(); MB.data.renderOverlaysSoon(); });
      MB.freqs.onReady(() => MB.data.restyle('airports')); // towered airports get their color once frequencies are known
      MB.on('project', () => MB.data.applyState());
    }
    MB.ui.renderSettings();
    if (window.innerWidth < 640) document.getElementById('sidebar').classList.add('collapsed');
    MB.emit('units', MB.state.units);
    MB.emit('history');
    MB.tools.set('select');

    // name tooltips for named features
    if (ported('markers')) Object.keys(MB.featureLayers).forEach(id => { const f = MB.featureLayers[id]; if (f.mb.name) MB.ui.bindNameTip(f); });

    // URL parameters (?q=, ?lat=&lon=, ?center=, ?poi=), and in the desktop app gengis:// links opened while it runs
    MB.applyUrlParams();
    if (window.gengisDesktop && window.gengisDesktop.onLink) window.gengisDesktop.onLink(q => MB.applyUrlParams(q));

    // PWA
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      if (!MB.native.app) watchForUpdate(); // (the Android app updates through Google Play: no "reload to update" there)
      navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker not registered', e));
    }
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      MB.installPrompt = e;
      document.getElementById('installBtn').classList.remove('hidden');
    });
    window.addEventListener('online', () => MB.toast('Back online'));
    window.addEventListener('offline', () => MB.toast('Offline: cached map tiles only, search unavailable'));
    window.addEventListener('resize', () => MB.map.invalidateSize());
    window.addEventListener('pagehide', () => MB.saveNow());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') MB.saveNow(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window.MB);
