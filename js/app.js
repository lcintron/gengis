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

  /* No map: what the page shows instead of an empty box.
   *
   * Two ways to get here, and the same answer to both: the engine cannot start at all (this device has no WebGL,
   * or the browser turned it off), or the engine's context was lost and never came back (a graphics driver reset,
   * a laptop switching cards, too many WebGL pages at once). Either way the map is gone and nothing can bring it
   * back in this page.
   *
   * What the user is owed here is their work. Everything below the map keeps running, and the message carries the
   * one thing that matters: a way to put the project in a file. With a project open that is the project itself;
   * with none - the engine failed before start-up got that far - it is whatever this device has saved, read
   * straight out of storage without a map anywhere near it. */
  let noMapShown = false;
  function noMapMessage(e, lost) {
    const map = document.getElementById('map');
    if (!map || noMapShown) return;
    noMapShown = true;
    map.classList.add('mb-no-map');
    map.innerHTML = '<div class="mb-no-map-box" role="alert">' + MB.ICON.warn +
      '<h2>' + (lost ? 'The map stopped being drawn' : 'This device cannot draw the map') + '</h2>' +
      '<p>' + (lost
        ? 'GenGIS draws its map with WebGL, and this device\'s graphics stopped answering. Reloading the page usually brings the map back.'
        : 'GenGIS draws its map with WebGL, which this browser or this device does not offer. Everything the map shows needs it, so there is nothing to draw.') +
      '</p><p class="note">' + advice(lost) + '</p>' +
      '<div class="mb-no-map-saves"></div></div>';
    rescue(map.querySelector('.mb-no-map-saves'), lost);
    console.warn('The map engine could not start', e);
  }

  // What to try, in the shell this is running in: a browser can be changed or set up differently, the desktop app
  // and the Android app cannot.
  function advice(lost) {
    if (lost) return 'If it keeps happening, switch hardware acceleration off and on again, or update the graphics driver.';
    if (window.gengisDesktop) return 'Update your graphics driver, then start GenGIS again. A machine with no 3D graphics at all cannot show the map.';
    if (MB.native && MB.native.app) return 'Update Android System WebView from the Play Store, then open GenGIS again.';
    return 'Try another browser, or switch hardware acceleration on in this one\'s settings.';
  }

  /* The way out with your work. A project that is open is written by the app's own Save (it reads the project, not
   * the map, so it works with no map at all); with nothing open, every project this device has saved is offered,
   * newest first, straight from storage. */
  function rescue(box, lost) {
    if (!box) return;
    if (lost) {
      box.innerHTML = '<button type="button" class="btn primary with-icon" data-act="save-open">' + MB.btnInner('save', 'Save the project as a file') + '</button>' +
        '<p class="note">Your project is still here, and still saved on this device.</p>';
      box.querySelector('[data-act="save-open"]').addEventListener('click', () => MB.saveToFile());
      return;
    }
    const saved = MB.projects && MB.projects.list ? MB.projects.list() : Promise.resolve([]);
    saved.then(list => {
      if (!list.length) {
        const kept = MB.projects && MB.projects.mirrorFile && MB.projects.mirrorFile();
        if (!kept) return;
        list = [{ id: kept.id, name: kept.name, savedAt: Date.parse(kept.savedAt) || 0, mirror: true }];
      }
      box.innerHTML = '<p>Your projects are still on this device. Save one as a file:</p><ul class="mb-no-map-list"></ul>';
      const ul = box.querySelector('ul');
      list.slice(0, 10).forEach(r => {
        const li = document.createElement('li');
        li.innerHTML = '<span>' + MB.escapeHtml(r.name || 'Untitled map') + '</span>' +
          '<button type="button" class="btn small with-icon">' + MB.btnInner('download', 'Save as a file') + '</button>';
        li.querySelector('button').addEventListener('click', () => saveStored(r));
        ul.appendChild(li);
      });
    }, () => { /* no storage to read: the message alone */ });
  }

  // One saved project, written to a file with no map and no project model in between: the stored copy is already
  // exactly what a project file holds.
  async function saveStored(row) {
    const data = row.mirror ? (MB.projects.mirrorFile && MB.projects.mirrorFile()) : await MB.projects.dataOf(row.id).catch(() => null);
    if (!data) { MB.toast('That project could not be read'); return; }
    const name = (data.name || 'map').replace(/[^\w\- ]+/g, '_').trim() || 'map';
    if (await MB.download(name + MB.PROJECT_EXT, JSON.stringify(data, null, 1))) MB.toast('Project saved');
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
    // The graphics context gone for good: the map cannot come back in this page, so say so where the map was and
    // leave the user a way to put their project in a file. Everything else goes on running.
    MB.map.on('enginelost', () => noMapMessage(new Error('the WebGL context was lost and did not come back'), true));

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
    MB.compass.init(); // which way the map is facing, and the way back to north (shown only while it is turned)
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
