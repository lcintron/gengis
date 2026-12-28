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
  // A tile is downloaded once it has been wanted for a moment: in a quick zoom most are out of the view again before they
  // come, and the service has done the work. What this device has is shown at once all the same, and so is the first
  // view after switching on, though that may be tilting the map.
  const WANTED_MS = 100, FIRST_MS = 1000;
  let first = null, soon = null;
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
    if (had) had.copies++; else wanted.set(key, { z, x, y, copies: 1, failed: !!failed, ctrl: null, since: Date.now() });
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
    const now = Date.now();
    for (const [key, t] of wanted) {
      if (running >= (shaded.baseMapLoaded() ? AT_ONCE : BEHIND_THE_BASE)) return;
      if (t.ctrl || t.failed || !needed(t)) continue;
      const left = first ? 0 : t.since + WANTED_MS - now;
      if (left > 0) { // (they are in the order they were wanted in: this is the next to be old enough)
        if (!soon) soon = setTimeout(() => { soon = null; download(); }, left);
        return;
      }
      t.ctrl = new AbortController();
      running++;
      MB.elevStore.get(SOURCE, t.z, t.x, t.y, { signal: t.ctrl.signal }).then(r => !!r.bytes || r.reason === 'absent', () => false).then(came => {
        running--;
        if (wanted.get(key) === t) { // (else nobody waits for it any more)
          t.ctrl = null;
          if (came) {
            wanted.delete(key);
            if (held) held.tiles.push(t); else refresh([t]);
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

  /* While something on standing ground is held under the pointer, the ground stays as it is: heights that arrive are given
   * to the engine when it is let go. Else the pixel it was taken at is another place, and it is put down that far off.
   * `who`: what holds it (a tool). Each lets go of its own hold only, and the last one lets the heights in. */
  let held = null;
  function hold(map, who) {
    if (held) held.by.add(who);
    if (held || !map._ground) return;
    if (map._groundRise > 0 && map._groundRise < 1) glide(map, map._groundWanted ? 1 : 0, true);
    map._ground.rise(true);
    held = { tiles: [], by: new Set([who]) };
    held.over = new Promise(done => { held.done = done; });
  }
  function letIn(who) {
    if (!held || !held.by.delete(who) || held.by.size) return;
    const h = held;
    held = null;
    h.done();
    if (shaded && h.tiles.length) refresh(h.tiles);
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
      if (shaded && !(signal && signal.aborted)) {
        want(z, x, y, !!r.bytes);
        shaded.engine().triggerRepaint(); // (it draws none for a 404, and only falls idle after a frame)
      }
      throw refused();
    }
    if (held) await held.over;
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
   * thirty of them: 240 MB at 256 px, 960 MB at 512, which looks no better. A window about 2,560 px wide or more may
   * need more than thirty at the greatest tilt, and draws them all again in every frame. Room for more is not worth its
   * memory: at 4K a frame took 17.8 ms with thirty and 16.8 with fifty, each some milliseconds more or less from run to
   * run. And with shapes on the ground it saves nothing: they are drawn into a second texture for each tile, for which
   * the engine takes the first one's instead of a new one, so that both are drawn again whatever room there is.
   */
  const FULL_AT = 20;
  const GROUND_PX = 256;
  const growth = pitch => smooth(Math.min(1, Math.max(0, pitch / FULL_AT)));

  function raise(map) {
    const gl = map.engine();
    if (!map._groundSource) {
      map._groundSource = 'mb-ground-' + (++generation);
      register();
      gl.addSource(map._groundSource, source(GROUND_PX));
    }
    shaded = map;
    noteDrift(gl.transform);
    ownCamera(map);
    countFromChosen(map);
    gl.setTerrain({ source: map._groundSource, exaggeration: share(map) });
    gl.terrain.mbDrift = (from, to) => drifted(map, from, to);
    ownTiles(map);
    layFloor(map);
    map._groundTold = map._groundTold || { zoom: gl.getZoom() };
    map._groundMiddle = null;
    map._ground = new Ground(map);
  }
  /* Where no base map is drawn - its tiles are still coming, or this device has none of them - standing ground would be
   * glass: what lies behind a hill is seen through it, and so are the engine's walls down from the edge of each tile, as
   * streaks. So under everything it is painted in the color the page has behind the map. */
  const FLOOR = 'mb-ground-floor';
  function layFloor(map) {
    if (map.engine().getLayer(FLOOR)) return;
    map.addEngineLayer({ id: FLOOR, type: 'background', paint: { 'background-color': getComputedStyle(map.getContainer()).backgroundColor } }, 'floor');
  }
  /* The engine gives an elevation tile a new texture whenever a tile beside it arrives, and forgets the one it had: a
   * megabyte each time, a hundred in a minute of moving about. So the one it had is handed back first, and is then the
   * very one it is given.
   * And each tile stands at the share of its height it has risen to (Ground.arrived), drawn as well as read. */
  function ownTiles(map) {
    const t = map.engine().terrain, was = t.getTerrainData, height = t.getElevation;
    if (!was) return;
    t.getTerrainData = function (id) {
      const tile = this.tileManager.getSourceTile(id, true);
      if (tile && tile.demTexture && tile.needsTerrainPrepare) tile.clearTextures(this.painter);
      const out = was.call(this, id);
      if (map._ground) out.u_terrain_exaggeration *= map._ground.risen(out.tile);
      return out;
    };
    t.getElevation = function (id, x, y, extent) {
      const h = height.call(this, id, x, y, extent);
      return map._ground && map._ground.rising() ? h * map._ground.risen(this.getTerrainData(id).tile) : h;
    };
  }
  function lower(map) {
    if (!map._ground) return;
    grow(map);
    map._ground = map._groundDrift = map._groundWheel = map._groundEase = map._groundTurn = null;
    map._groundRise = 1; // (made flat on its way up or down: the next time it comes with the tilt)
    map.engine().setTerrain(null);
    map.removeEngineLayer(FLOOR);
    showAll(map);
    wantAnew(map);
  }
  // How much of its height the ground has: what the tilt gives it, of what switching it on or off has left it (glide).
  const share = map => growth(map.engine().getPitch()) * (map._groundRise === undefined ? 1 : map._groundRise);
  function grow(map) { map._ground.grow(share(map)); keepZoom(map); }
  // The ground as the tilt wants it. It comes off at the end of a movement only: the engine finishes an animation or a
  // drag with the ground it began it with.
  function follow(map) {
    if (!map.styleReady()) return;
    const gl = map.engine(), pitch = gl.getPitch();
    if (map._ground) {
      if (pitch && (map._groundWanted || map._groundRise) || gl.isMoving()) grow(map);
      else { lower(map); if (!map._groundWanted) letGo(map); }
    } else if (pitch && map._groundWanted) raise(map);
  }
  /* Switched off while it stands, the ground sinks as it does when the map is tilted back, and it comes up the same way.
   * Nothing moves the camera meanwhile, so the frames are asked for here. */
  const GLIDE_MS = 400;
  const smooth = t => t * t * (3 - 2 * t);
  const atRest = () => document.hidden || !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); // (nobody looks, or nobody wants things to move)
  function glide(map, to, atOnce) {
    const from = map._groundRise === undefined ? 1 : map._groundRise, start = Date.now(), turn = map._groundTurn = { to };
    const still = atOnce || atRest();
    const step = () => {
      if (map._groundTurn !== turn || !map._ground) return; // (switched again, or the ground has gone meanwhile)
      const t = still ? 1 : Math.min(1, (Date.now() - start) / kit.terrain.glideMs);
      map._groundRise = t < 1 ? from + (to - from) * smooth(t) : to;
      follow(map);
      map.engine().triggerRepaint();
      if (t < 1) requestAnimationFrame(step); else { map._groundTurn = null; tellZoom(map); restSoon(map); }
    };
    step();
  }
  // The ground is another one than it was, and rests: what is laid out on the screen by where it lies is laid out anew
  // (js/grids.js). Told once for all the tiles that come together.
  const REST_MS = 100;
  function restSoon(map) {
    clearTimeout(map._restTimer);
    map._restTimer = setTimeout(() => { if (!map._groundTurn && !(map._ground && map._ground.rising())) map.fire('groundrest'); }, REST_MS);
  }
  /* A drag over hills ends with the camera where it is and the middle at another height, so the engine gives the map
   * another zoom: 13 becomes 12.87. That is true of the ground there, and wrong for the flat map, whose zoom nobody
   * changed. So it is kept apart, and goes as the ground goes. `flat`: the zoom without it. `by`: what the ground at its
   * whole height adds. `at`: the zoom it was last left at; at any other, somebody has zoomed, and that counts. */
  const same = (a, b) => Math.abs(a - b) < 1e-6;
  function noteDrift(transform) {
    const proto = Object.getPrototypeOf(transform), was = proto.recalculateZoomAndCenter;
    if (!was || was.mbDrift) return;
    proto.recalculateZoomAndCenter = function (terrain) {
      const from = this.zoom;
      was.call(this, terrain);
      if (terrain && terrain.mbDrift) terrain.mbDrift(from, this.zoom);
    };
    proto.recalculateZoomAndCenter.mbDrift = true;
  }
  function drifted(map, from, to) {
    alongWithEase(map);
    // the engine reckons from where it has pushed the camera out of a hill to: nobody chose that zoom, but the one before it
    const lift = map._groundLift;
    map._groundLift = null;
    if (lift && same(lift.to, from)) drifted(map, lift.from, lift.to);
    let d = map._groundDrift;
    const wheel = map._groundWheel;
    map._groundWheel = null;
    if (!d) { if (same(from, to)) return; d = map._groundDrift = { flat: from, by: 0, at: from }; }
    // (zoomed by hand in this very movement: the chosen zoom goes along, and the ground's share stays)
    const last = atLast(map, from), whole = Math.max(0.05, share(map));
    if (last || !same(d.at, from)) d.flat = wheel && wheel.to !== undefined ? wheel.to : d.flat + from - d.at;
    if (last) d.by = (from - d.flat) / whole;
    d.by += (to - from) / whole;
    d.at = to;
  }
  function keepZoom(map) {
    const gl = map.engine(), d = map._groundDrift, tr = gl.transform;
    if (!d || alongWithEase(map) || (gl.handlers && gl.handlers._terrainMovement)) return;
    const asked = gl._requestedCameraState || tr, lifted = !same(asked.zoom, tr.zoom);
    if (!same(d.at, asked.zoom)) { map._groundDrift = null; return; }
    const zoom = d.flat + d.by * share(map);
    if (same(zoom, asked.zoom) && zoom !== d.flat) return;
    asked.setZoom(zoom);
    if (asked !== tr && !lifted) tr.setZoom(zoom);
    d.at = asked.zoom;
    if (!same(d.at, zoom)) d.by = (d.at - d.flat) / Math.max(0.05, share(map));
  }
  // At the end of the map's zooms the camera cannot show all that the hills add: the rest is let go of, or the way back
  // from there would begin with it.
  const atLast = (map, zoom) => same(zoom, map.engine().getMaxZoom()) || same(zoom, map.engine().getMinZoom());
  // What the hills have added to the zoom of the map as it is now, in a zoom by hand still what it was when that began.
  const byHand = map => { const h = map.engine().handlers; return !!(h && h._terrainMovement); };
  function hillShare(map) {
    alongWithEase(map);
    const d = map._groundDrift; // (kept while the graphics context is lost)
    return d && (byHand(map) || same(d.at, map.engine().transform.zoom)) ? d.at - d.flat : 0;
  }
  // The graphics context is lost, maybe in the middle of a zoom: what the hills add is theirs also when they come back.
  // The engine does not end that movement by itself, or it reckons the zoom from ground that is not there.
  function keepShare(map) {
    const by = hillShare(map), h = map.engine().handlers, zoom = map.engine().getZoom();
    if (map._groundDrift && !map._groundEase) { map._groundDrift.flat = zoom - by; map._groundDrift.at = zoom; } // (a glide goes on)
    if (h) h._terrainMovement = false;
    map._groundWheel = null;
  }
  /* Zoomed by hand, the map counts from the zoom that was chosen. The engine counts from the camera's, and rounds it to
   * quarters: what the hills had added would be taken for chosen, a little more each time. And the hills keep their share:
   * before a mountainside the camera is whole levels nearer than was chosen, and one level in from there is nearer still.
   * A double click, a double tap and the keys ask for the zoom in one place, and glide to another (easeOnHills). The wheel
   * reads the camera itself: it is shown one without the hills, and what it makes of that is a difference, which is the
   * same for the real one. */
  function countFromChosen(map) {
    const gl = map.engine(), wheel = gl.scrollZoom, own = wheel && wheel._tr, frame = wheel && wheel.renderFrame;
    if (map._groundHands || !own || !frame) return;
    map._groundHands = true;
    gl.mbAdded = () => hillShare(map);
    easeOnHills(map);
    Object.defineProperty(Object.getPrototypeOf(own), 'zoom', { configurable: true, get() { return this.transform.zoom - (this._map.mbAdded ? this._map.mbAdded() : 0); } });
    wheel._tr = {
      get center() { return own.center; },
      get transform() {
        const tr = own.transform, by = map._ground && map._groundWheel ? map._groundWheel.by : 0;
        return by ? Object.create(tr, { zoom: { value: tr.zoom - by }, scale: { value: Math.pow(2, tr.zoom - by) }, applyConstrain: { value: (at, zoom) => tr.applyConstrain(at, zoom) } }) : tr;
      }
    };
    wheel.renderFrame = function () {
      const turned = this._delta !== 0;
      if (turned && this._targetZoom === undefined) { const by = hillShare(map); map._groundWheel = by ? { by } : null; }
      const out = frame.call(this);
      if (turned && map._groundWheel) map._groundWheel.to = this._targetZoom;
      return out;
    };
  }
  // A key, a double click, a double tap or + and -: the glide to the zoom that is asked for goes by as much as on the flat
  // map, from where the camera is. A key that moves or turns the map asks for the zoom it has, which is then none.
  function easeOnHills(map) {
    const gl = map.engine(), ease = gl.easeTo;
    gl.easeTo = function (o, data) {
      const byKeys = data && data.originalEvent && !o.freezeElevation; // (a map let go of: below)
      if (!map._ground || !map._groundDrift || o.zoom === undefined || !(o.chosen || byKeys)) return ease.call(this, o, data);
      this.stop();
      map._groundEase = null;
      const d = map._groundDrift, now = gl._requestedCameraState || gl.transform, snap = gl.getZoomSnap();
      if (!d || !same(d.at, now.zoom)) return ease.call(this, o, data);
      const most = zoom => map._constrainCamera(now.center, zoom).zoom, to = most(snap ? Math.round(o.zoom / snap) * snap : o.zoom);
      const opts = Object.assign({}, o, { zoom: most(to + d.by * share(map)) });
      if (same(to, d.flat)) delete opts.zoom;
      else if (same(opts.zoom, d.at)) d.flat = to; // (the camera is as near as it goes)
      else map._groundEase = { from: d.flat, to, at: d.at, end: opts.zoom };
      gl._zoomSnap = 0; // (what is asked for here is no whole quarter)
      try { ease.call(this, opts, data); } finally { gl._zoomSnap = snap; }
      if (map._groundEase) map._groundEase.running = gl._onEaseEnd;
      return this;
    };
    // Fingers let go while they still move: the map glides on to a quarter of a zoom, which is one of the chosen zoom too.
    const inertia = gl.handlers && gl.handlers._inertia, glideOn = inertia && inertia._onMoveEnd;
    if (glideOn) inertia._onMoveEnd = function (pan) {
      const by = hillShare(map), snap = gl.getZoomSnap();
      if (!by || !snap) return glideOn.call(this, pan);
      gl._zoomSnap = 0;
      let to;
      try { to = glideOn.call(this, pan); } finally { gl._zoomSnap = snap; }
      if (!to || to.zoom === undefined) return to;
      const quarters = (to.zoom - by) / snap; // (onward, as the engine rounds it)
      return Object.assign(to, { chosen: true, zoom: (to.zoom > gl.transform.zoom ? Math.ceil(quarters - 1e-9) : Math.floor(quarters + 1e-9)) * snap });
    };
  }
  // The chosen zoom goes along with such a glide, wherever it is ended. Whether one is running.
  function alongWithEase(map) {
    const e = map._groundEase, d = map._groundDrift, gl = map.engine();
    if (!e) return false;
    if (!d || ('running' in e && (!e.running || e.running !== gl._onEaseEnd))) { map._groundEase = null; return false; }
    const zoom = (gl._requestedCameraState || gl.transform).zoom;
    d.flat = same(zoom, e.end) ? e.to : e.from + (zoom - e.at) * (e.to - e.from) / (e.end - e.at);
    d.at = zoom;
    return true;
  }
  // The engine says nothing of a zoom that changed in these ways, and texts and labels that grow with the map go by it.
  function tellZoom(map) {
    const told = map._groundTold, zoom = map.engine().getZoom();
    if (told && !same(told.zoom, zoom)) map.engine().fire('zoomend');
  }

  /* The middle of the map lies on the ground, at every step of the camera: as the ground grows under it, and over hill and
   * valley as an animation passes them. The engine keeps a height of its own for it, taken when a movement began. In an
   * animation that began on the flat map that is one left over from an earlier one, and in a drag that tilts the map it
   * is the flat map's: the camera is then thought to be inside the ground and is moved out of it, up to four zoom levels.
   * A drag that moves the map holds the middle at the height it had, whatever it passes over, and so does the glide after
   * any drag: it ends without a jump. That height was read off the ground somewhere: where the ground itself changes
   * there - its heights arrive, or it grows with the tilt - the middle goes with it by as much. Else the ground rises
   * into the camera, and the engine pushes it out by whole zoom levels. Heights that arrive where the middle has only
   * been dragged to are no reason to move it: the camera was at its true height already. */
  function ownCamera(map) {
    const gl = map.engine(), update = gl._updateElevation, lift = gl._elevateCameraIfInsideTerrain;
    if (map._groundCamera || !update || !lift) return;
    map._groundCamera = true;
    gl._updateElevation = function (k) { if (map._ground) carryMiddle(map); else update.call(this, k); };
    // out of a hill it is really in: the zoom that costs is the hill's too (drifted)
    gl._elevateCameraIfInsideTerrain = function (state) {
      const out = lift.call(this, state), lifted = map._ground && out.zoom !== undefined && !same(out.zoom, state.zoom);
      map._groundLift = null;
      if (lifted && !this._requestedCameraState) drifted(map, state.zoom, out.zoom); // (it is not asked again from where it was)
      else if (lifted) map._groundLift = { from: state.zoom, to: out.zoom };
      return out;
    };
  }
  // The ground at a place: its height, and whether that is read off the tile for it and not off a coarser one, or none.
  function look(map, ll, zoom) {
    // (told by its level: asked for the tile itself, the engine may look under an address from before it knew the source)
    const t = map.engine().terrain, id = t._getOverscaledTileIDFromLngLatZoom(ll, zoom).tileID, tile = t.tileManager.getSourceTile(id, true);
    const here = !!(tile && tile.dem) && tile.tileID.overscaledZ >= Math.min(DEEPEST, id.overscaledZ - t.tileManager.deltaZoom);
    return { ll, height: t.getElevationForLngLatZoom(ll, zoom), here, share: t.exaggeration };
  }
  function carryMiddle(map) {
    const gl = map.engine(), tr = gl.transform, asked = gl._requestedCameraState, at = asked || tr;
    const under = look(map, at.center, at.tileZoom), read = map._groundMiddle;
    if (read && ((gl.handlers && gl.handlers._terrainMovement) || (gl._easeFrameId && gl._easeOptions && gl._easeOptions.freezeElevation))) {
      let now = look(map, read.ll, at.tileZoom), by = now.height - read.height;
      if (read.here && !now.here) { // (out of the view, and let go of by the engine: it is as it was)
        now = Object.assign({}, read, { height: read.share ? read.height * under.share / read.share : 0, share: under.share });
        by = now.height - read.height;
      } else if (!now.here && under.here) { // (it never came there, and is here: from now on this is where the height is from)
        by = under.height - (read.under && read.under.ll === under.ll ? read.under : read).height;
        now = under;
      }
      if (by) for (const state of asked ? [tr, asked] : [tr]) state.setElevation(state.elevation + by);
      map._groundMiddle = Object.assign({}, now, { under });
      return;
    }
    map._groundMiddle = under;
    gl._elevationFreeze = false;
    tr.setElevation(under.height);
    if (asked) asked.setElevation(under.height); // (what the movement goes on from)
  }
  function setGroundOn(map) {
    if (map._groundWanted) {
      if (!map._ground) { map._groundRise = map.engine().getPitch() ? 0 : 1; follow(map); }
      if (map._groundTurn ? map._groundTurn.to !== 1 : map._groundRise !== 1) glide(map, 1);
    } else if (map._ground) glide(map, 0); else letGo(map);
  }
  function letGo(map) {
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
  const RISE_MS = 300;
  const known = new WeakSet(); // the engine's tiles that have had their heights
  function Ground(map) {
    this._map = map;
    this._stale = true;
    this._rising = new Map(); // tile -> { from: when it began, share }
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
      carryMiddle(this._map);
      t.exaggeration = share;
      if (t.options) t.options.exaggeration = share;
      this.redrawn();
      carryMiddle(this._map);
    },
    // The engine's own picture of the ground (its zoom about the pointer goes by it) is out of date: tiles that come
    // while the camera is still are not noticed by it.
    redrawn() {
      this._stale = true;
      const p = this._map.engine().painter;
      if (p && p.terrainFacilitator) p.terrainFacilitator.depthDirty = true;
    },
    /* The heights of a tile are here, and until now there was level ground in its place: it rises to them, a moment long,
     * and the middle of the map goes with it. Where a coarser tile stood in for it, it takes that one's place, at the
     * height that one has risen to: the two are nearly the same. */
    arrived(tile) {
      if (!tile.dem || known.has(tile)) return;
      known.add(tile);
      if (atRest()) return;
      const tiles = this._map.engine().terrain.tileManager;
      let over = null;
      for (let z = tile.tileID.overscaledZ - 1; z >= 0 && !(over && over.dem); z--) over = tiles.findTileInCaches(tile.tileID.scaledTo(z).key);
      if (over && over.dem && !this._rising.has(over)) return;
      const first = !this._rising.size;
      this._rising.set(tile, over && over.dem ? Object.assign({}, this._rising.get(over)) : { from: Date.now(), share: 0 });
      if (first) requestAnimationFrame(() => this.rise());
    },
    rising() { return this._rising.size; },
    risen(tile) {
      if (tile) this.arrived(tile); // (the engine draws it a frame before it says that it is here)
      const r = this._rising.size ? this._rising.get(tile) : null;
      return r ? r.share : 1;
    },
    rise(atOnce) {
      if (!this._rising.size || this._map._ground !== this) return;
      const now = Date.now();
      for (const [tile, r] of this._rising) {
        const t = atOnce ? 1 : (now - r.from) / kit.terrain.riseMs;
        if (t < 1) r.share = smooth(Math.max(0, t)); else this._rising.delete(tile);
      }
      this.redrawn();
      carryMiddle(this._map);
      this._map.engine().triggerRepaint();
      if (this._rising.size) requestAnimationFrame(() => this.rise()); else restSoon(this._map);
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
    // The place under a pixel were the ground level, at the height it has at `at` or at the middle of the map: with the
    // hills in front and behind left out. (A summit may be higher than the eye, and has no such plain below it.)
    level(p, at) {
      this._look();
      const tr = this._map.engine().transform, high = at ? this.height((at.lng + 180) / 360, mercatorY(at.lat)) : tr.elevation;
      const q = this._at(p, Math.min(high, (tr.elevation + tr.getCameraAltitude()) / 2));
      return this._place(q.x, q.y);
    },
    // Whether the eye has a place in sight, or ground in front of it. `near`: how far off, in pixels of the map, the
    // ground met may lie and still be the same.
    sees(ll, near) {
      const map = this._map, met = this.unproject(this.project(ll)), z = map.getZoom();
      return kit.project(met, z).distanceTo(kit.project(ll, z)) <= (near || 24);
    }
  };

  /* What is drawn on the page - pins, texts, labels - lies over the engine's picture, and would show through a mountain.
   * It is faded there, and lets the pointer through. A look down a line of sight costs up to a quarter of a millisecond
   * on a slow device, so all of them are looked at at most every so often, a few milliseconds' worth at a time.
   */
  const LOOK_MS = 100, LOOK_FOR = 4, BEHIND = 'mb-behind';
  const elementOf = obj => (kit.Popup && obj instanceof kit.Popup ? null : obj._icon || obj._container || null);
  // What is selected, being edited or has the keyboard stays as it is, and so do the handles of it.
  function stays(obj, el) {
    const from = obj._source && obj._source._icon;
    return obj.options.pane === 'mb-edit' || el.classList.contains('mb-selected') || !!(from && from.classList.contains('mb-selected')) || el.contains(document.activeElement);
  }
  function lookBehind(map) {
    if (map._behindTimer) { map._behindAgain = true; return; }
    if (!map._htmlDrawn || !map._htmlDrawn.size) return;
    let list = null, i = 0;
    const look = () => {
      map._behindTimer = 0;
      if (!map._ground) return;
      if (!list) { list = [...map._htmlDrawn]; map._behindAgain = false; }
      for (const end = performance.now() + LOOK_FOR; i < list.length && performance.now() < end; i++) {
        const obj = list[i], el = elementOf(obj);
        if (!el || obj._mbOff || !obj._latlng || !map._htmlDrawn.has(obj)) continue;
        const behind = !stays(obj, el) && !map._ground.sees(obj._latlng);
        if (behind !== !!obj._mbBehind || behind !== el.classList.contains(BEHIND)) { obj._mbBehind = behind; el.classList.toggle(BEHIND, behind); }
      }
      if (i < list.length) map._behindTimer = setTimeout(look, 16);
      else if (map._behindAgain) { list = null; i = 0; map._behindTimer = setTimeout(look, LOOK_MS); }
    };
    map._behindTimer = setTimeout(look, LOOK_MS);
  }
  function showAll(map) {
    clearTimeout(map._behindTimer);
    map._behindTimer = 0;
    for (const obj of map._htmlDrawn || []) if (obj._mbBehind) { obj._mbBehind = false; const el = elementOf(obj); if (el) el.classList.remove(BEHIND); }
  }

  function apply(map) {
    if (!!map._reliefWanted !== !!map._relief) { if (map._reliefWanted) putOn(map); else takeOff(map); }
    setGroundOn(map);
  }
  // What is wanted is applied once the style is up, which it is not while the graphics context is lost (whenStyleReady).
  function watch(map) {
    if (map._reliefWatched) return;
    map._reliefWatched = true;
    const gl = map.engine();
    // The standing ground went with the context, but the engine goes on holding it: the frames it draws before the style
    // is back up would throw for it.
    gl.on('webglcontextlost', () => {
      if (map._ground) { keepShare(map); map._ground = null; gl.terrain = null; gl._elevationFreeze = false; showAll(map); }
      map._groundTurn = null;
      if (held) { held.done(); held = null; } // (what the new context asks for does not wait for the pointer)
      if (shaded === map) forgetAll();
      map.whenStyleReady(() => {
        if (gl.getTerrain && gl.getTerrain()) gl.setTerrain(null); // (as it stood then: put up again below, as it is to stand now)
        map.removeEngineLayer(FLOOR);
        map._groundRise = 1;
        follow(map);
        apply(map);
        const d = map._groundDrift;
        if (!map._ground && d) { map._groundDrift = null; if (same(d.at, gl.getZoom())) gl.jumpTo({ zoom: d.flat }); } // (made flat or switched off meanwhile)
      });
    });
    const ours = e => !!e.sourceId && (e.sourceId === map._relief || e.sourceId === map._groundSource);
    gl.on('dataabort', e => { const c = ours(e) && e.coord && e.coord.canonical; if (c) unwant(c.z + '/' + c.x + '/' + c.y); });
    // (while the map is tilted the ground follows the camera, and what is asked of it is asked of this very frame)
    gl.on('move', () => {
      alongWithEase(map); // (also while the graphics context is lost)
      if (!map._ground && !(map._groundWanted && gl.getPitch())) return;
      follow(map);
      if (map._ground) { carryMiddle(map); map._ground.changed(); }
    });
    gl.on('render', () => {
      if (!map._ground) return;
      map._ground.changed();
      lookBehind(map);
      if (map._groundMoved) { map._groundMoved = false; restSoon(map); }
    });
    gl.on('zoomend', () => { if (map._groundTold) map._groundTold.zoom = gl.getZoom(); });
    gl.on('data', e => { if (map._ground && e.sourceId === map._groundSource && e.tile) { map._ground.arrived(e.tile); map._ground.redrawn(); carryMiddle(map); restSoon(map); } });
    // (zoomed out, a coarser tile may be needed that was only asked for meanwhile, or that failed while it was not)
    gl.on('moveend', () => {
      const lift = map._groundLift;
      map._groundLift = null;
      if (lift && map._ground) drifted(map, lift.from, lift.to);
      if (map._ground) { carryMiddle(map); follow(map); }
      map._groundMoved = true; // (the next frame picks the tiles for this view: those it still has come without a word)
      tellZoom(map);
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
    // Something on it is held under the pointer, or let go of (js/edit/core.js).
    holdGround(on, who) { if (on) hold(this, who); else letIn(who); },
    // What is drawn on the page has changed while the map stands still: one more or moved (js/mapkit/html.js), or another
    // one selected (js/terrainui.js). Which of it is behind a hill is looked at again.
    lookBehind() { if (this._ground) lookBehind(this); },
    // Whether it is standing now: places are then no plane on the screen, but the ground js/mapkit/terrain.js holds.
    hasTerrain() { return !!this._ground; },
    // Whether the eye has that place in sight, and no ground in front of it.
    inSight(ll, near) { return !this._ground || this._ground.sees(kit.latLng(ll), near); },
    // The zoom without what the ground under the middle adds to it: the one + and - count from (js/mapkit/map.js).
    flatZoom() { return this.getZoom() - hillShare(this); },
    // The map's own zoom as it was saved beside the chosen one (js/project.js): it comes back with the ground, and goes
    // with it.
    setGroundZoom(zoom) {
      const gl = this.engine(), at = gl.getZoom();
      this._groundDrift = { flat: at, by: (zoom - this.getZoom()) / Math.max(0.05, growth(gl.getPitch())), at };
      if (this._ground) { grow(this); tellZoom(this); gl.triggerRepaint(); }
      return this;
    },
    // The connection is back: tiles that did not come are asked for again, at once.
    refreshRelief() {
      if (sources(this).length) { round = 0; askAgain(); }
      return this;
    },
    // How many tiles of the view are not shaded, and how many are still on their way or rising (js/export.js).
    reliefMissing() { return sources(this).length ? kit.terrain.missing() : 0; },
    reliefLoading() { return sources(this).length ? [...wanted.values()].filter(t => !t.failed && needed(t)).length + (this._ground ? this._ground.rising() : 0) : 0; }
  });

  kit.terrain = {
    scheme: SCHEME, handler, STRENGTH, againMs: AGAIN_MS, glideMs: GLIDE_MS, riseMs: RISE_MS,
    missing: () => (shaded ? [...wanted.values()].filter(needed).length : 0)
  };
})(window.MB);
