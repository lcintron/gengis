/* GenGIS map kit - the shape of the ground: relief shading, a hillshade over the base map and under the drawing, and
 * the ground itself standing up while the map is tilted.
 *
 * The engine is given gengis-dem://t/{z}/{x}/{y} and asks this file for every elevation tile; this file asks the
 * store (js/elevstore.js), which answers from memory, from this device or from the service. So a tile is downloaded
 * once whoever wants it, a place seen before is shaded with no connection, and no address reaches the engine.
 *
 * Nothing here runs until one of the two is first switched on: no protocol, no source, no request.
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

  let shaded = null;          // the map relief or 3D ground is on
  const sources = map => [map._relief, map._ground && map._groundSource].filter(Boolean);
  const refresh = tiles => sources(shaded).forEach(id => {
    try { shaded.engine().refreshTiles(id, tiles.map(t => ({ z: t.z, x: t.x, y: t.y }))); } catch (e) { /* the source has gone */ }
  });
  const wanted = new Map();   // 'z/x/y' -> { z, x, y, copies, failed, ctrl }: asked for by the engine and not here
  let running = 0, round = 0, timer = null;
  // Nothing is downloaded until the view has been left alone for a moment: in a quick zoom most tiles are out of it
  // again before they come, and the service has done the work. What this device has is shown at once all the same, and
  // so is the first view after switching on, though that may be tilting the map.
  const QUIET_MS = 100, FIRST_MS = 1000;
  let quiet = null, first = null;
  function viewChanged() {
    clearTimeout(quiet);
    quiet = first ? null : setTimeout(() => { quiet = null; download(); }, QUIET_MS);
  }
  function switchedOn() { clearTimeout(first); first = setTimeout(() => { first = null; }, FIRST_MS); }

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
    if (!shaded || quiet) return;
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
            refresh([t]);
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
  const source = tileSize => ({ type: 'raster-dem', tiles: [SCHEME + '://t/{z}/{x}/{y}'], tileSize, encoding: 'terrarium', maxzoom: DEEPEST });
  // One of the two has gone: what is still wanted is wanted by the other, which asks for it again. Or by nobody.
  function wantAnew(map) {
    const left = [...wanted.values()];
    forgetAll();
    if (!sources(map).length) shaded = null; else if (shaded === map) refresh(left);
  }
  function takeOff(map) {
    const id = map._relief, gl = map.engine();
    if (!id) return;
    map._relief = null;
    map.removeEngineLayer(id);
    if (gl.getSource(id)) gl.removeSource(id);
    wantAnew(map);
  }
  function putOn(map) {
    const id = map._relief = 'mb-relief-' + (++generation);
    shaded = map;
    register();
    map.engine().addSource(id, source(SIZE));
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

  /* ---------------------------------------------------------------- the ground standing up
   * Only while the map is tilted. From straight above the map is exactly the flat one it is without any of this, and
   * the ground grows out of it with the tilt, whole at FULL_AT degrees, so that nothing jumps on the way up or down.
   *
   * The engine draws a tile of standing ground into a texture of 2 x 2 pixels to each pixel of the tile, and keeps
   * thirty of them: 240 MB at 256 px, 960 MB at 512. So it is 256, but for a window that needs more than thirty tiles
   * of that size: there all of them would be drawn again in every frame.
   */
  const FULL_AT = 20;
  const WIDE = 5e6;       // pixels of the page: about thirty tiles of 256 at the greatest tilt
  const growth = pitch => { const t = Math.min(1, Math.max(0, pitch / FULL_AT)); return t * t * (3 - 2 * t); };

  function raise(map) {
    const gl = map.engine(), size = map.getSize(), px = size.x * size.y > WIDE && !kit.Browser.touch ? SIZE : SIZE / 2;
    if (!map._groundSource || map._groundPx !== px) {
      const was = map._groundSource;
      map._groundSource = 'mb-ground-' + (++generation);
      map._groundPx = px;
      register();
      gl.addSource(map._groundSource, source(px));
      if (was && gl.getSource(was)) gl.removeSource(was);
    }
    shaded = map;
    gl.setTerrain({ source: map._groundSource, exaggeration: growth(gl.getPitch()) });
    map._ground = new Ground(map);
  }
  function lower(map) {
    if (!map._ground) return;
    map._ground = null;
    map.engine().setTerrain(null);
    wantAnew(map);
  }
  // The ground as the tilt wants it. It comes off at the end of a movement only: the engine finishes an animation or a
  // drag with the ground it began it with.
  function follow(map) {
    if (map._reliefAway) return;
    const gl = map.engine(), pitch = gl.getPitch();
    if (!map._groundWanted || !pitch) {
      if (map._ground && (!pitch || !map._groundWanted) && !gl.isMoving()) lower(map);
      else if (map._ground) map._ground.grow(growth(pitch));
      return;
    }
    if (!map._ground) raise(map); else map._ground.grow(growth(pitch));
  }
  // The middle of the map lies on the ground, and in an animation of the app's it goes over hill and valley as it passes
  // them. The engine would hold it at the height it had at the start and let it drop at the end: a jump after a
  // flight, and one as the map comes flat. (A drag it holds as well, and rightly: there it ends without one, and so
  // does the glide after it.)
  function carryMiddle(gl) {
    if (!gl._elevationFreeze || (gl.handlers && gl.handlers._terrainMovement) || (gl._easeOptions && gl._easeOptions.freezeElevation)) return;
    gl._elevationFreeze = false;
    const tr = gl.transform, height = gl.terrain.getElevationForLngLatZoom(tr.center, tr.tileZoom);
    tr.setElevation(height);
    if (gl._requestedCameraState) gl._requestedCameraState.setElevation(height); // (the animation's own, which it goes on from)
  }
  function setGroundOn(map) {
    if (map._reliefAway) return;
    if (map._groundWanted) { follow(map); return; }
    if (map._ground && map.engine().isMoving()) map.engine().stop();
    lower(map);
    const id = map._groundSource, gl = map.engine();
    if (!id) return;
    map._groundSource = null;
    if (gl.getSource(id)) gl.removeSource(id);
  }

  /* Where things are on the screen while the ground stands: what js/mapkit/map.js asks (toScreen, fromScreen). The
   * engine has an answer for both, but one is a hundred times too slow for a map of objects and the other reads a
   * picture of the ground back from the graphics card, coarse and sometimes old. So a place is given the height it is
   * drawn at, read from the very tiles the engine draws, and a pixel is followed down until it meets that ground.
   *
   * Everything of the engine's own insides that the app uses for this is here (tests/terrain.test.js looks each of
   * them up in the vendored engine).
   */
  const EXTENT = 8192;
  const BISECT = 24;
  function Ground(map) {
    this._map = map;
    this._stale = true;
    const self = this;
    this._heights = { getElevationForLngLat: ll => self.height((ll.lng + 180) / 360, mercatorY(ll.lat)) };
  }
  const mercatorY = lat => (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2;
  Ground.prototype = {
    changed() { this._stale = true; },
    // The height it stands at, as a share of the real one. The engine would build everything anew if it were told in
    // its own way, which is no matter for a frame.
    grow(share) {
      const gl = this._map.engine(), t = gl.terrain;
      if (!t || t.exaggeration === share) return;
      t.exaggeration = share;
      if (t.options) t.options.exaggeration = share;
      this.redrawn();
    },
    // The engine's own picture of the ground (its zoom about the pointer goes by it) is out of date: tiles that come
    // while the camera is still are not noticed by it.
    redrawn() {
      this._stale = true;
      const p = this._map.engine().painter;
      if (p && p.terrainFacilitator) p.terrainFacilitator.depthDirty = true;
    },
    // The tiles the ground is drawn in now, by level, deepest first, and the heights they lie between.
    _look() {
      if (!this._stale) return;
      this._stale = false;
      const t = this._terrain = this._map.engine().terrain, levels = new Map();
      let lo = Infinity, hi = -Infinity;
      for (const tile of t.tileManager.getRenderableTiles()) {
        const c = tile.tileID.canonical;
        if (!levels.has(c.z)) levels.set(c.z, new Map());
        levels.get(c.z).set(c.x * Math.pow(2, c.z) + c.y, tile.tileID);
        const m = t.getMinMaxElevation(tile.tileID);
        if (m.minElevation !== null) { lo = Math.min(lo, m.minElevation); hi = Math.max(hi, m.maxElevation); }
      }
      this._levels = [...levels].sort((a, b) => b[0] - a[0]);
      this._lo = lo > hi ? 0 : Math.min(lo, 0);
      this._hi = lo > hi ? 0 : Math.max(hi, 0);
    },
    // The height the ground is drawn at, in meters, at a place in shares of the world.
    height(x, y) {
      this._look();
      x -= Math.floor(x);
      for (const [z, tiles] of this._levels) {
        const n = Math.pow(2, z), tx = Math.floor(x * n), ty = Math.floor(y * n), id = tiles.get(tx * n + ty);
        if (id) return this._terrain.getElevation(id, (x * n - tx) * EXTENT, (y * n - ty) * EXTENT, EXTENT);
      }
      return 0; // (off the screen)
    },
    project(ll) {
      const p = this._map.engine().transform.locationToScreenPoint({ lng: ll.lng, lat: Math.max(-85.0511, Math.min(85.0511, ll.lat)) }, this._heights);
      return kit.point(p.x, p.y);
    },
    // Where a place would be on the screen at the lowest height there is in the view, and at the highest.
    reach(ll) {
      this._look();
      const tr = this._map.engine().transform;
      return [this._lo, this._hi].map(h => { const p = tr.locationToScreenPoint(ll, { getElevationForLngLat: () => h }); return kit.point(p.x, p.y); });
    },
    // The place on the plane at that height the pixel looks at, in shares of the world.
    _at(p, height) {
      const tr = this._map.engine().transform;
      return tr.screenPointToMercatorCoordinateAtZ(p, height - tr.elevation || 1e-9);
    },
    _place(x, y) { return kit.latLng(360 / Math.PI * Math.atan(Math.exp((1 - 2 * y) * Math.PI)) - 90, x * 360 - 180); },
    // The place under a pixel: down the line of sight, from above the highest ground to below the lowest, in steps of
    // four pixels at the most, and between the last two halved until it is exact. Past the edge of the ground, the
    // place it would be on a plain at the lowest height.
    unproject(p) {
      this._look();
      const top = this._hi + 1, low = this._lo - 1, a = this._at(p, top), b = this._at(p, low);
      const dx = b.x - a.x, dy = b.y - a.y, world = kit.scale(this._map.getZoom());
      const under = t => this.height(a.x + dx * t, a.y + dy * t) - (top + (low - top) * t) >= 0;
      const n = Math.max(BISECT, Math.min(400, Math.ceil(Math.hypot(dx, dy) * world / 4)));
      let t0 = 0, t1 = 0;
      for (let i = 1; i <= n && !t1; i++) { if (under(i / n)) t1 = i / n; else t0 = i / n; }
      if (!t1) return this.low(p);
      for (let i = 0; i < BISECT; i++) { const m = (t0 + t1) / 2; if (under(m)) t1 = m; else t0 = m; }
      return this._place(a.x + dx * t1, a.y + dy * t1);
    },
    // The same on a plain at the lowest height: no ridge hides anything of that, so it is what the view reaches to.
    low(p) { this._look(); const q = this._at(p, this._lo); return this._place(q.x, q.y); },
    // Whether the eye has a place in sight, or ground in front of it. `near`: how far off, in pixels of the map, the
    // ground met may lie and still be the same.
    sees(ll, near) {
      const map = this._map, met = this.unproject(this.project(ll)), z = map.getZoom();
      return kit.project(met, z).distanceTo(kit.project(ll, z)) <= (near || 24);
    }
  };

  function apply(map) {
    if (map._reliefAway) return;
    if (!!map._reliefWanted !== !!map._relief) { if (map._reliefWanted) putOn(map); else takeOff(map); }
    setGroundOn(map);
  }
  // A lost graphics context takes the engine's style with it, and what comes back is the style of that moment. So
  // nothing is changed meanwhile, and what is wanted by then is applied once the style is up again.
  function watch(map) {
    if (map._reliefWatched) return;
    map._reliefWatched = true;
    const gl = map.engine();
    // The standing ground went with the context, but the engine goes on holding it: the frames it draws before the style
    // is back up would throw for it.
    gl.on('webglcontextlost', () => {
      map._reliefAway = true;
      if (map._ground) { map._ground = null; gl.terrain = null; gl._elevationFreeze = false; }
      if (shaded === map) forgetAll();
    });
    gl.on('style.load', () => {
      if (!map._reliefAway) return;
      map._reliefAway = false;
      if (gl.getTerrain && gl.getTerrain()) gl.setTerrain(null); // (as it stood then: put up again below, as it is to stand now)
      apply(map);
    });
    const ours = e => !!e.sourceId && (e.sourceId === map._relief || e.sourceId === map._groundSource);
    gl.on('dataabort', e => { const c = ours(e) && e.coord && e.coord.canonical; if (c) unwant(c.z + '/' + c.x + '/' + c.y); });
    // (while the map is tilted the ground follows the camera, and what is asked of it is asked of this very frame)
    gl.on('move', () => {
      if (sources(map).length) viewChanged();
      if (!map._ground && !(map._groundWanted && gl.getPitch())) return;
      follow(map);
      if (map._ground) { carryMiddle(gl); map._ground.changed(); }
    });
    gl.on('render', () => { if (map._ground) map._ground.changed(); });
    gl.on('data', e => { if (map._ground && e.sourceId === map._groundSource && e.tile) map._ground.redrawn(); });
    // (zoomed out, a coarser tile may be needed that was only asked for meanwhile, or that failed while it was not)
    gl.on('moveend', () => {
      if (map._ground) { carryMiddle(gl); follow(map); }
      download();
      askAgainLater();
    });
  }

  kit.Map.include({
    // Relief shading, on or off. Off leaves neither a layer nor a source behind.
    setRelief(on) {
      if (on && !this._reliefWanted) switchedOn();
      this._reliefWanted = !!on;
      watch(this);
      this.whenStyleReady(() => apply(this)); // (the style is up a moment after the map: what is wanted by then counts)
      return this;
    },
    // The ground standing up while the map is tilted, on or off.
    setGround(on) {
      if (on && !this._groundWanted) switchedOn();
      this._groundWanted = !!on;
      watch(this);
      this.whenStyleReady(() => apply(this));
      return this;
    },
    // Whether it is standing now: places are then no plane on the screen, but the ground js/mapkit/terrain.js holds.
    hasTerrain() { return !!this._ground; },
    // Whether the eye has that place in sight, and no ground in front of it.
    inSight(ll, near) { return !this._ground || this._ground.sees(kit.latLng(ll), near); },
    // The connection is back: tiles that did not come are asked for again, at once.
    refreshRelief() {
      if (sources(this).length) { round = 0; askAgain(); }
      return this;
    },
    // How many tiles of the view are not shaded, and how many of those are still on their way (js/export.js).
    reliefMissing() { return sources(this).length ? kit.terrain.missing() : 0; },
    reliefLoading() { return sources(this).length ? [...wanted.values()].filter(t => !t.failed && needed(t)).length : 0; }
  });

  kit.terrain = {
    scheme: SCHEME, handler, STRENGTH, againMs: AGAIN_MS,
    missing: () => (shaded ? [...wanted.values()].filter(needed).length : 0)
  };
})(window.MB);
