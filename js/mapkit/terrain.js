/* GenGIS map kit - the shape of the ground: relief shading, a hillshade over the base map and under the drawing.
 *
 * The engine is given gengis-dem://t/{z}/{x}/{y} and asks this file for every elevation tile; this file asks the
 * store (js/elevstore.js), which answers from memory, from this device or from the service. So a tile is downloaded
 * once whoever wants it, a place seen before is shaded with no connection, and no address reaches the engine.
 *
 * Nothing here runs until relief is first switched on: no protocol, no source, no request.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};

  const SCHEME = 'gengis-dem';
  const SOURCE = 'mapterhorn'; // (the readout can be set to another source; its coarse levels are no ground to shade)
  const SIZE = 512;            // the service's tiles; the engine cannot join tiles of different sizes
  const DEEPEST = 12;          // the level the worldwide data is whole at: deeper ones are stretched from it
  // The engine's own zoom numbers, one below the app's: shading from the app's zoom 5, weaker from 14 on, where the
  // data is stretched and gets soft.
  const FIRST_ZOOM = 4;
  const STRENGTH = ['interpolate', ['linear'], ['zoom'], 4, 0.3, 7, 0.45, 13, 0.45, 17, 0.15];

  // One tile's picture as the engine reads heights from it: the pixels as they are, no color handling. As an
  // ImageBitmap the engine's worker reads it, not the page.
  async function picture(what) {
    try {
      return await createImageBitmap(what, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    } catch (e) {
      if (!e || e.name !== 'TypeError') throw e; // older Safari refuses the options themselves, not the picture
      return createImageBitmap(what);
    }
  }
  // Where the service has no tile (404: open sea) the ground is level at 0 m. The picture is made anew each time,
  // because the engine gives it away to its worker.
  let sea = null;
  function level() {
    if (!sea) {
      sea = new ImageData(SIZE, SIZE);
      for (let i = 0; i < sea.data.length; i += 4) { sea.data[i] = 128; sea.data[i + 3] = 255; } // 128, 0, 0: 0 m
    }
    return picture(sea);
  }

  /* ---------------------------------------------------------------- the tiles
   * The engine loads its pictures sixteen at a time, base map and relief alike, and a tile it waits for holds one of
   * those places. So it is never let wait for the network here: a tile this device has is handed over, and any other
   * is refused at once, noted as wanted, downloaded by this file and given to the engine when it is there. A service
   * that is slow or gone holds up nothing but the shading.
   */
  const AT_ONCE = 6;          // downloads at a time
  const BEHIND_THE_BASE = 2;  // and while the base map is still loading: its tiles come first
  // How long until tiles that did not come are asked for again, longer each time. (the tests shorten these)
  const AGAIN_MS = [5000, 15000, 45000, 120000];

  let shaded = null;          // the map relief is on
  const wanted = new Map();   // 'z/x/y' -> { z, x, y, copies, failed, ctrl }: asked for by the engine and not here
  let running = 0, round = 0, timer = null;

  // Whether a tile is one the view is drawn from. The engine also asks for the coarser ones above a tile it was
  // refused, to show meanwhile; what is stored of those it gets, but none is downloaded for that. A tilted view is
  // drawn from several levels: there it is one if nothing finer on it is wanted.
  function needed(t) {
    const gl = shaded.engine();
    if (t.z >= Math.min(DEEPEST, Math.round(gl.getZoom()))) return true;
    if (!gl.getPitch()) return false;
    for (const f of wanted.values()) if (f.z > t.z && f.x >> (f.z - t.z) === t.x && f.y >> (f.z - t.z) === t.y) return false;
    return true;
  }
  function want(z, x, y, failed) {
    const key = z + '/' + x + '/' + y, had = wanted.get(key);
    if (had) had.copies++; else wanted.set(key, { z, x, y, copies: 1, failed: !!failed, ctrl: null });
    if (failed) askAgainLater(); else setTimeout(download, 0); // (all of a view first, then the first of them)
  }
  // The engine has let go of a tile. (A world drawn twice has it twice.)
  function unwant(key) {
    const t = wanted.get(key);
    if (!t || --t.copies > 0) return;
    wanted.delete(key);
    if (t.ctrl) t.ctrl.abort();
  }
  function forgetAll() {
    clearTimeout(timer); timer = null; round = 0;
    for (const t of wanted.values()) if (t.ctrl) t.ctrl.abort();
    wanted.clear();
  }

  function download() {
    if (!shaded) return;
    for (const [key, t] of wanted) {
      if (running >= (shaded.baseMapLoaded() ? AT_ONCE : BEHIND_THE_BASE)) return;
      if (t.ctrl || t.failed || !needed(t)) continue;
      t.ctrl = new AbortController();
      running++;
      MB.elevStore.get(SOURCE, t.z, t.x, t.y, { signal: t.ctrl.signal }).then(r => !!r.bytes || r.reason === 'absent', () => false).then(came => {
        running--;
        if (wanted.get(key) === t) { // (else nobody waits for it any more)
          t.ctrl = null;
          if (came) {
            wanted.delete(key);
            try { shaded.engine().refreshTiles(shaded._relief, [{ z: t.z, x: t.x, y: t.y }]); } catch (e) { /* the source has gone */ }
          } else { t.failed = true; askAgainLater(); }
        }
        download();
      });
    }
  }
  // No connection, a service in trouble, or no more downloads for now: whatever is still wanted by then is asked for
  // again, unless nobody is looking (the page being shown again begins the wait anew).
  function askAgainLater() {
    if (timer || document.hidden || !shaded || ![...wanted.values()].some(t => t.failed && needed(t))) return;
    timer = setTimeout(() => { timer = null; if (!document.hidden) askAgain(); }, kit.terrain.againMs[Math.min(round++, kit.terrain.againMs.length - 1)]);
  }
  function askAgain() {
    clearTimeout(timer); timer = null;
    for (const t of wanted.values()) t.failed = false;
    download();
  }

  // The error says 404 for the engine's sake: it takes any other for trouble worth reporting. It names no address.
  function refused() { return Object.assign(new Error('elevation tile not here'), { status: 404 }); }
  async function handler(params, abort) {
    const m = /^gengis-dem:\/\/t\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    if (!m) throw refused();
    const z = +m[1], x = +m[2], y = +m[3], signal = abort && abort.signal;
    const r = await MB.elevStore.get(SOURCE, z, x, y, { signal, local: true });
    if (signal && signal.aborted) throw refused();
    let data = null;
    if (r.reason === 'absent') data = await level();
    else if (r.bytes) {
      if (r.old) MB.elevStore.get(SOURCE, z, x, y).catch(() => {}); // shown as it is, and fetched anew for the next time
      try { data = await picture(new Blob([r.bytes])); } catch (e) { /* not a picture */ }
      if (!data || data.width !== SIZE || data.height !== SIZE) { data = null; MB.elevStore.drop(SOURCE, z, x, y); }
    }
    if (!data) {
      if (shaded && !(signal && signal.aborted)) want(z, x, y, !!r.bytes);
      throw refused();
    }
    if (!kit.terrain.missing()) round = 0; // the view is whole: the next trouble is a new one
    return { data };
  }

  let added = false;
  function register() {
    if (added || !window.maplibregl) return;
    window.maplibregl.addProtocol(SCHEME, handler);
    added = true;
    document.addEventListener('visibilitychange', () => askAgainLater());
  }

  // A name of its own each time, as for the base map: under the same name the engine keeps the tiles it had.
  let generation = 0;
  function takeOff(map) {
    const id = map._relief, gl = map.engine();
    if (!id) return;
    map._relief = shaded = null;
    forgetAll();
    map.removeEngineLayer(id);
    if (gl.getSource(id)) gl.removeSource(id);
  }
  function putOn(map) {
    const id = map._relief = 'mb-relief-' + (++generation);
    shaded = map;
    register();
    map.engine().addSource(id, { type: 'raster-dem', tiles: [SCHEME + '://t/{z}/{x}/{y}'], tileSize: SIZE, encoding: 'terrarium', maxzoom: DEEPEST });
    map.addEngineLayer({
      id, type: 'hillshade', source: id, minzoom: FIRST_ZOOM,
      paint: {
        'hillshade-exaggeration': STRENGTH,
        // lit from the top left of the screen however the map is turned: lit from below, hills read as valleys
        'hillshade-illumination-anchor': 'viewport', 'hillshade-illumination-direction': 315,
        // light enough for the map's own names and lines to stay readable, on a light map as on a dark one
        'hillshade-shadow-color': 'rgba(20, 24, 40, 0.6)', 'hillshade-highlight-color': 'rgba(255, 255, 255, 0.28)', 'hillshade-accent-color': 'rgba(20, 24, 40, 0.3)'
      }
    }, 'relief');
  }

  function apply(map) {
    if (map._reliefAway || map._reliefWanted === !!map._relief) return;
    if (map._reliefWanted) putOn(map); else takeOff(map);
  }
  // A lost graphics context takes the engine's style with it, and what comes back is the style of that moment. So
  // nothing is changed meanwhile, and what is wanted by then is applied once the style is up again.
  function watch(map) {
    if (map._reliefWatched) return;
    map._reliefWatched = true;
    const gl = map.engine();
    gl.on('webglcontextlost', () => { map._reliefAway = true; if (shaded === map) forgetAll(); });
    gl.on('style.load', () => { if (map._reliefAway) { map._reliefAway = false; apply(map); } });
    gl.on('dataabort', e => { const c = e.sourceId === map._relief && e.coord && e.coord.canonical; if (c) unwant(c.z + '/' + c.x + '/' + c.y); });
    // (zoomed out, a coarser tile may be needed that was only asked for meanwhile, or that failed while it was not)
    gl.on('moveend', () => { download(); askAgainLater(); });
  }

  kit.Map.include({
    // Relief shading, on or off. Off leaves neither a layer nor a source behind.
    setRelief(on) {
      this._reliefWanted = !!on;
      watch(this);
      this.whenStyleReady(() => apply(this)); // (the style is up a moment after the map: what is wanted by then counts)
      return this;
    },
    // The connection is back: tiles that did not come are asked for again, at once.
    refreshRelief() {
      if (this._relief) { round = 0; askAgain(); }
      return this;
    },
    // How many tiles of the view are not shaded, and how many of those are still on their way (js/export.js).
    reliefMissing() { return this._relief ? kit.terrain.missing() : 0; },
    reliefLoading() { return this._relief ? [...wanted.values()].filter(t => !t.failed && needed(t)).length : 0; }
  });

  kit.terrain = {
    scheme: SCHEME, handler, STRENGTH, againMs: AGAIN_MS,
    missing: () => (shaded ? [...wanted.values()].filter(needed).length : 0)
  };
})(window.MB);
