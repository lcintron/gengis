/* GenGIS map kit - the map itself: the one place in the app that knows MapLibre GL JS.
 *
 * The app asks the map about forty things, in 413 lines across 33 files, and it asks them in the words the previous
 * map library used: a place is [lat, lng], a zoom is the app's own zoom number (the one the status line shows, where
 * a whole level is a whole level of 256 px tiles), a pixel is a Point, and an event carries { latlng, containerPoint,
 * originalEvent }. MapLibre speaks none of those: it takes [lng, lat], counts a zoom from a 512 px grid (so its
 * number is one lower), and hands out { lngLat, point }. This file is the only translator, so that
 *   - nothing above it has to change when the engine does, and
 *   - the two conversions that are easy to get wrong - the axis order and the zoom offset - happen once each.
 *
 * The camera orbits the flat map: it can be turned and tilted, never rolled, and the map is never a globe. Every
 * screen position goes through one place (_screen below), which asks the engine the moment the map is off north or
 * off flat, so the thirty-odd places above that measure in pixels did not have to change. Flat and north-up, every
 * one of them answers the same pixel it always did.
 *
 * What the engine is told:
 *   - its worker is loaded from a file of ours by an absolute address, because the desktop app runs from file://;
 *   - the style starts empty; a base map adds one raster source and layer (js/mapkit/basemap.js);
 *   - zoomSnap 0.25, which is what makes a wheel notch a quarter level, as js/app.js has always done it;
 *   - credits are the kit's own control, not the engine's;
 *   - the rule that holds the camera is the kit's own (_constrainCamera), so that the world may be looked at from as
 *     far out as a project asks.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};
  const { Evented, extend, setOptions, latLng, latLngBounds, point } = kit;

  // MapLibre counts its zoom from a 512 px grid and the app from a 256 px one, so one of its levels is one of ours
  // minus one. Every number crossing this file is converted exactly once.
  const ZOOM_OFFSET = 1;
  const toEngineZoom = z => z - ZOOM_OFFSET;
  const toAppZoom = z => z + ZOOM_OFFSET;
  // A place, each way round.
  const toLngLat = ll => { const p = latLng(ll); return [p.lng, p.lat]; };

  // How far the map may be tilted. 60 degrees is the engine's own default maximum, and at 60 the horizon is still
  // off the top of the screen: there is no sky in the picture and no pointer position that is not on the ground,
  // so fromScreen always has an answer. Raising it past the horizon would need a guard there.
  const MAX_PITCH = 60;
  /* How far the pointer may move during a press and still have been a click, in pixels.
   *
   * One number for everything that has to tell a click from a drag: the engine is given it (its clickTolerance,
   * which holds the pan, the turn and the tilt still until the pointer is that far away, in a straight line), and
   * the right-click menu below is opened by the same rule. The two have to agree - a hand that shifts three pixels while
   * right-clicking must either turn the map or open the menu, and never neither, which is what the engine's own
   * three pixels against a menu the engine drops the moment any handler has run gave: a twitch and no menu.
   */
  const CLICK_PX = 5;
  const wasDrag = press => press.far >= CLICK_PX;
  // How far a drag sideways turns the map, in degrees for every pixel: a quarter turn in 300 px.
  const TURN_PER_PX = 0.3;
  /* What a wheel's first notch looks like, against the start of a swipe on a trackpad: a step of a whole
   * line or more (Firefox: a fine wheel and some touchpads give parts of one), or whole notches of 120, which is what
   * a mouse reports, and a step of some size. Both, because some browsers
   * give 120 for the smallest swipe as well - and at 30 px a step the engine calls a swipe a wheel too, once the
   * event after it has come. (deltaMode is read before deltaY, as the engine does: Firefox gives lines only to a page
   * that has asked for them first.)
   * A pinch on a trackpad arrives as a wheel with Ctrl, and is never one. */
  const WHEEL_PAUSE = 400;   // the engine's own: after so many ms without an event, the next one is a first one
  const isNotch = e => !e.ctrlKey && (e.deltaMode === 1 ? Math.abs(e.deltaY) >= 1
    : !!e.wheelDeltaY && e.wheelDeltaY % 120 === 0 && Math.abs(e.deltaY) >= 30);
  const DEG = Math.PI / 180;
  // A screen vector turned by so many degrees clockwise on screen (y counts downwards, which is why this is the
  // usual matrix with the sign of the angle flipped where it shows).
  function turn(p, deg) {
    if (!deg) return point(p.x, p.y);
    const a = deg * DEG, cos = Math.cos(a), sin = Math.sin(a);
    return point(p.x * cos - p.y * sin, p.x * sin + p.y * cos);
  }

  /* The largest picture this device will really draw, in pixels each way.
   *
   * The engine holds its own canvas to 4096 px whatever the device can do (its maxCanvasSize option), so a picture
   * asked for at three times the pixels of a wide window came back smaller than asked for and was stretched to fit.
   * The real limit is the graphics driver's, and this reads it from a context of its own - before any map exists,
   * because the engine is told the number when it is built. If the driver then will not give what it promised, the
   * engine lowers the number itself on its first resize, which is why it is safe to ask for the whole of it.
   */
  let deviceFrame = null;
  const FRAME_CAP = 16384;   // and no further: a side past this is a picture no browser will write out anyway
  function framePixels(doc) {
    if (deviceFrame !== null) return deviceFrame;
    deviceFrame = 4096;
    try {
      const canvas = doc && doc.createElement ? doc.createElement('canvas') : null;
      const gl = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl'));
      if (gl) {
        const n = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
        if (n > 0) deviceFrame = Math.max(4096, Math.min(n, FRAME_CAP));
        const lose = gl.getExtension && gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext(); // the context was for this one question: it is not left holding a slot
      }
    } catch (e) { /* no WebGL here: the engine's own 4096 stands */ }
    return deviceFrame;
  }

  // The engine's lowest and highest zoom, as it will take them.
  const ENGINE_MIN = -2, ENGINE_MAX = 24;
  // How long a graphics context that was lost is given to come back before the map is called gone for good: this many
  // seconds with the page on screen.
  const ENGINE_LOST_AFTER = 4;
  // A color or an opacity that changes is there at once. The engine would fade it for 300 ms, but it keeps the pictures
  // standing ground is covered with from the first frame of that on: there the old one stayed.
  const EMPTY_STYLE = () => ({ version: 8, transition: { duration: 0, delay: 0 }, sources: {}, layers: [] });
  const clampEngineZoom = z => Math.max(ENGINE_MIN, Math.min(ENGINE_MAX, z));

  /* Every step of every movement, the engine lifts the camera out of the terrain it may have gone into: it copies the
   * whole camera three times over, with all of its matrices, and writes the last copy back. That was about a fifth of what
   * the scripts did in a frame of a pan. On flat ground nothing is lifted, and the step has been made on the camera
   * itself, so what is written back is what was there: it is left out.
   *
   * What the engine would have lifted for is asked at every step, never once: terrain, the hook an app may give it to
   * have a say in the camera (it is then handed a copy, which has to be written back), and a camera under the ground or
   * past the zenith. It is the engine's own private step, so any other release than the one this was read in keeps it
   * whole (tests/mapkitmap.test.js reads the vendored one; tests/e2e/camera.spec.js makes both ways of every step). */
  const LIFT_READ_IN = '5.24.2';
  function leaveOutTheLift(gl) {
    const lib = window.maplibregl, whole = gl._applyUpdatedTransform;
    if (!lib.getVersion || lib.getVersion() !== LIFT_READ_IN || typeof whole !== 'function') return;
    gl._applyUpdatedTransform = function (camera) {
      const flat = !this.terrain && !this.transformCameraUpdate && camera === this.transform && camera.elevation >= 0 && camera.pitch <= 90;
      return flat ? undefined : whole.call(this, camera);
    };
  }

  /* A picture that is ready too late for the screen waits for its next refresh, and from then on every picture does,
   * however quick: at each refresh the browser shows the one that is waiting, and the new one takes its place. One slow
   * frame - the first of a pan, a row of tiles - so leaves the map a whole refresh behind the finger until the finger
   * stops. One frame left out empties the queue: the waiting picture is shown in its place, and the next is on time
   * again. The queue also hid the slow frames that come after, though: with nothing waiting, each of those is seen as
   * one picture standing for two refreshes.
   *
   * So once a frame of a movement was late, one is left out as soon as a few in a row have been quick: earlier, while
   * whatever made it late is still going on, the map would only fall behind again. The start of a movement counts as
   * late unless the device is a fast one: the first touch does work of its own before the first frame, which no frame's
   * time shows. Never on a device that is mostly late, nor on a page that is given every other refresh only (a battery
   * saver): it would only cost frames. Nor after the finger has held still, when nothing waits any more. Nothing is lost
   * by it: what the finger did meanwhile is in the next.
   *
   * Nor while the map moves by itself (a glide, a flight, an arrow key): there is no finger to be behind, and it only
   * looked less even. The engine calls that easing, and ends it before a finger moves the map.
   *
   * The step is the engine's own private one, so this too is for the release it was read in, and for no other. The queue
   * is Chromium's, and that is where it was measured: no other browser gets it. */
  const REFRESH_MS = 1000 / 60;
  const LATE = 0.9;        // the part of a refresh after which a frame is too late for it,
  const QUICK = 0.66;      // the part that is well in time,
  const FAST = 0.2;        // and what a frame usually takes where even the start of a movement is in time
  const QUICK_FRAMES = 5;  // so many quick ones in a row, and one is left out
  const FRAMES_KNOWN = 30; // what is usual is told from this many
  function catchUp(gl) {
    const lib = window.maplibregl, draw = gl._render;
    if (!lib.getVersion || lib.getVersion() !== LIFT_READ_IN || typeof draw !== 'function' || typeof MessageChannel !== 'function') return;
    if (!/Chrome\//.test((window.navigator || {}).userAgent)) return;
    const over = new MessageChannel(), took = [], steps = [];
    const know = (list, ms) => { list.push(ms); if (list.length > FRAMES_KNOWN) list.shift(); };
    const of = (list, part) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * part)];
    // The time of the last frame drawn, how long it took, and how many have been quick since one was not. Then what the
    // map may be behind by, a late frame or the start of a movement, and whether it was led, not moving by itself.
    let refresh = REFRESH_MS, at = 0, last = 0, quick = 0, late = false, begun = false, led = false;
    // The browser comes to this once it has done everything else of the frame.
    over.port1.onmessage = () => {
      last = performance.now() - at;
      know(took, last);
      quick = last < refresh * QUICK ? quick + 1 : 0;
      if (last > refresh * LATE) late = true;
    };
    gl._render = function (now) { // (the time of the frame; none for a picture that is asked for at once: redraw)
      if (!now) return draw.call(this, now);
      const step = now - at, still = step - last > 2.5 * refresh; // nothing drawn for a while: nothing waits any more
      if (step > 1.5 * refresh) quick = 0;
      if (still || !this.isMoving()) late = begun = false;
      // asked only here: at the first movement of a page no frame is known yet to tell a fast device by
      if (begun && quick >= QUICK_FRAMES && of(took, 0.5) <= refresh * FAST) begun = false;
      if ((late || begun) && !this.isEasing() && quick >= QUICK_FRAMES &&
          of(took, 0.5) < refresh * QUICK && of(steps, 0.25) < 1.5 * REFRESH_MS) {
        late = begun = false;
        this.triggerRepaint();
        return this;
      }
      const drawn = draw.call(this, now), before = led;
      led = this.isMoving() && !this.isEasing();
      if (this.isMoving()) {
        if (led && !before) begun = true;
        if (step > 0 && !still) {
          know(steps, step);
          refresh = Math.min(REFRESH_MS, step);
        }
        at = now;
        over.port2.postMessage(0);
      }
      return drawn;
    };
  }

  // One of the engine's own handlers, behind the names the app switches them by. `moved` and `moving` are what the
  // kit asks the map's own drag about: whether a press has already moved the view, so that the click ending a drag
  // is not taken for a click on what was under it.
  //
  // One name of the app's can stand for several of the engine's: dragging is pan and turn and tilt together, so
  // that everything which freezes dragging for the length of an edit (js/edit/, js/scaletool.js, js/ink.js,
  // js/tools.js) freezes the camera with it, and no freeze list had to learn two new names.
  function handler(get, isMoving, hasMoved) {
    const all = () => { const h = [].concat(get()); return h.filter(Boolean); };
    return {
      enable() { for (const h of all()) h.enable(); return this; },
      disable() { for (const h of all()) h.disable(); return this; },
      enabled() { return all().some(h => h.isEnabled()); },
      moved: hasMoved || isMoving || (() => false),
      moving: isMoving || (() => false)
    };
  }

  // The panes: positioned boxes inside the map's element, in the order and at the heights the app has always drawn
  // in. What the map draws as HTML is drawn in them (js/mapkit/html.js); what the engine draws is in its own stack
  // (the slots below), placed at the height of the pane it belongs to.
  const PANE_Z = { tilePane: 200, overlayPane: 400, shadowPane: 500, markerPane: 600, tooltipPane: 650, popupPane: 700 };

  function contextLost(canvas) {
    const gl = canvas.getContext && (canvas.getContext('webgl2') || canvas.getContext('webgl'));
    return !!(gl && gl.isContextLost && gl.isContextLost());
  }

  // The slots a layer of the engine's own can be in, bottom to top (addEngineLayer): the floor of standing ground
  // (js/mapkit/terrain.js), the base map, the relief
  // shading on it, what the app draws over both, and the selection glow over all of it.
  const SLOTS = ['floor', 'base', 'relief', 'draw', 'top'];

  const KitMap = Evented.extend({
    options: {
      center: [0, 0], zoom: 1, minZoom: 0, maxZoom: 22,
      dragging: true, doubleClickZoom: true, boxZoom: true, scrollWheelZoom: true, touchZoom: true, keyboard: true,
      zoomSnap: 0.25, zoomDelta: 1, worldCopyJump: true, fadeDuration: 200
    },

    initialize(el, options) {
      setOptions(this, options);
      const container = this._container = kit.DomUtil.get(el);
      if (!container) throw new Error('Map container not found');

      // Absolute, built from the page's own base: the desktop app runs from file://, where a relative worker address
      // is resolved against the document and not against the script.
      if (window.maplibregl && !KitMap._workerSet) {
        window.maplibregl.setWorkerUrl(new URL('vendor/maplibre/maplibre-gl-csp-worker.js', document.baseURI).href);
        KitMap._workerSet = true;
      }

      const o = this.options;
      // The zoom range in the engine's own numbers, kept here because the camera rule below is asked for it before
      // the engine exists (the engine applies it while it is being built).
      this._zoomLimits = { min: clampEngineZoom(toEngineZoom(o.minZoom)), max: clampEngineZoom(toEngineZoom(o.maxZoom)) };
      this._zoomAim = null;
      this._gl = new window.maplibregl.Map({
        container,
        center: toLngLat(o.center),
        zoom: toEngineZoom(o.zoom),
        minZoom: this._zoomLimits.min,
        maxZoom: this._zoomLimits.max,
        transformConstrain: (center, zoom) => this._constrainCamera(center, zoom), // the camera rule, ours (see below)
        style: EMPTY_STYLE(),
        attributionControl: false,       // the credits are the kit's own control (js/mapkit/control.js)
        zoomSnap: o.zoomSnap,            // a wheel notch is a quarter level
        fadeDuration: o.fadeDuration,
        renderWorldCopies: true,
        // The camera orbits the flat map: Ctrl+drag and right-drag turn and tilt it, two fingers twist and tilt it,
        // Shift+arrows turn and tilt it. Never rolled, and never past the horizon (MAX_PITCH).
        rollEnabled: false, maxPitch: MAX_PITCH,
        // A drag to the right turns the map the same way wherever the pointer is. Left to itself the engine goes
        // around the middle of the screen, so one drag across the middle row turned the map both ways. Neither
        // option is in the engine's documentation: its mouse rotate handler reads them from this same object, beside
        // clickTolerance (`rotateDegreesPerPixelMoved` in vendor/maplibre/maplibre-gl-csp.js, one place;
        // tests/mapkitmap.test.js and tests/e2e/camera.spec.js fail if a later engine no longer does). They are the
        // mouse's alone: two fingers and Shift+arrows turn the map as they always did.
        aroundCenter: false, rotateDegreesPerPixelMoved: TURN_PER_PX,
        refreshExpiredTiles: false,      // a tile is refreshed by the service worker's own rules, not by the engine
        // As large a picture as this device will draw, rather than the engine's own 4096: a picture asked for at
        // three or four times the screen's pixels must be drawn at that size, not drawn smaller and stretched.
        maxCanvasSize: [framePixels(container.ownerDocument), framePixels(container.ownerDocument)],
        clickTolerance: CLICK_PX,       // nothing of the camera moves until the pointer has moved this far
        validateStyle: false
      });
      leaveOutTheLift(this._gl);
      catchUp(this._gl);

      // The camera, written on the container for the page to read: one CSS variable, set once per frame while the
      // map turns, which is what turns everything drawn on the page that lies on the ground (.mb-ground-angle in
      // css/app.css). The inline transform each of those elements already carries is left alone.
      this._bearingWritten = null;
      this._writeBearing();
      this._gl.on('rotate', () => this._writeBearing());
      this._gl.on('move', () => this._writeBearing());
      // Whether the press that is ending turned or tilted the map. The engine starts its rotate only once the
      // pointer has passed the click tolerance, so this is exactly "the camera was dragged, not clicked".
      this._cameraDragged = false;
      this._gl.on('mousedown', () => { this._cameraDragged = false; });
      this._gl.on('touchstart', () => { this._cameraDragged = false; this._pressStarts(null); });
      this._gl.on('rotatestart', () => { this._cameraDragged = true; });
      this._gl.on('pitchstart', () => { this._cameraDragged = true; });

      // Whether the press that is ending has dragged the view. It is held for the whole press, from the drag that
      // started until the next press, which is what the map library's own drag answered and what the click rule
      // needs: a drag can be broken off in the middle of a press - a view change the app asks for (a zoom, a flight,
      // the view an opened project jumps to) takes the camera over and ends the engine's drag there and then - and
      // the click that press leaves behind is still the drag's. Read as `dragging.moved()` below, which is what says
      // that the click ending a pan belongs neither to an object nor to the map (js/mapkit/html.js), so a pan broken
      // off in the middle no longer drops the selection.
      this._dragMoved = false;
      this._gl.on('mousedown', () => { this._dragMoved = false; });
      this._gl.on('touchstart', () => { this._dragMoved = false; });
      // The engine never hears a press an object keeps for itself (the marker that is picked), so the page says it too.
      container.addEventListener('pointerdown', () => { this._dragMoved = false; }, true);
      this._gl.on('dragstart', () => { this._dragMoved = true; }); // the engine's own pan, past its click tolerance

      // An animation that has finished (or been taken over) is no longer going anywhere: the next + or - counts
      // from the map itself again.
      this._gl.on('zoomend', () => { this._zoomAim = null; });

      // A tile that will not load must never put its address anywhere: a provider's key can be in it. The engine's
      // own error channel is read and dropped here, counted and nothing more.
      this._tileErrors = 0;
      // And one more frame is asked for: the engine draws none for a tile that was refused, and it only says that it
      // is idle after a frame - so with the last tiles refused, "Loading map tiles" stayed up until the map was moved.
      // The same for a picture on the ground, whose error names no tile. (The base map's and the relief's refused tiles
      // raise none: js/mapkit/basemap.js and terrain.js ask for that frame themselves. Only a source's errors carry its id: one
      // raised by drawing, on every frame, would never end.)
      this._gl.on('error', e => {
        this._tileErrors++;
        if (e && (e.tile || e.sourceId)) this._gl.triggerRepaint();
      });

      /* The graphics context, lost and either coming back or not. A driver reset, a laptop switching cards or too
       * many WebGL pages at once take the context away; the browser normally hands it back a moment later and the
       * engine redraws by itself. When it does not come back, the map is over for this page, and the app is told
       * once so that it can say so and let the user save their work (js/app.js, noMapMessage).
       * Only seconds with the page on screen count: a page in the background is not given its context back, so the
       * count begins again when it is shown. And they are counted one at a time: a single wait that was running when
       * the computer went to sleep would be over the moment it woke, before the browser had done anything. */
      this._gl.on('webglcontextlost', () => {
        this._styleGone();
        clearTimeout(this._lostTimer);
        let left = ENGINE_LOST_AFTER;
        const second = () => {
          left = container.ownerDocument.hidden ? ENGINE_LOST_AFTER : left - 1;
          this._lostTimer = left > 0 ? setTimeout(second, 1000) : 0;
          if (!left) { this._engineOver = true; this.fire('enginelost'); }
        };
        this._lostTimer = setTimeout(second, 1000);
      });
      this._gl.on('webglcontextrestored', () => { clearTimeout(this._lostTimer); this._lostTimer = 0; this._engineOver = false; });

      // Whether the engine's style is up, and what is waiting for it (see whenStyleReady).
      this._styleLoaded = false;
      this._styleWaiting = [];
      this._timesLost = 0;
      this._styleAway = null; // the engine's copy of the style, from a lost context until the style is back
      this._gl.on('load', () => this._styleUp());
      this._gl.on('style.load', () => { if (this._styleAway) this._styleUp(); });

      this._size = this._readSize();
      this._silent = 0;                // above zero while the map is resized for a picture (see _readFrame)
      this._pointerHooks = [];
      this._layerStack = [];           // the engine's own layers, bottom to top, as this file put them there
      this._layerSlot = {};            // and which slot each of them is in
      this._layers = {};
      this._panes = {};
      this._corners = kit.makeCorners(container);
      this._relaySize();
      this._relayEvents();
      this._startWheelAtOnce();
      // The click a drag of the map leaves behind is nobody's - not an object's and not the map's. The engine drops
      // one itself after a pan of its own, but a pan broken off in the middle keeps it: a view change the app asks
      // for (a zoom, a flight, the view an opened project jumps to) takes the camera over and ends the engine's drag
      // there and then, and the mouse-up of that same press then arrives as a click on whatever is under it - which
      // picked an object the user was only panning past, or dropped the selection they were holding. This hook is
      // the first of them, so nothing below hears such a click either (see dragging.moved, below).
      this.onPointer(type => type === 'click' && this.dragging.moved());

      // The handlers, by the names the app switches them by. Dragging is every way a press can move the camera -
      // pan, turn and tilt - so freezing it for the length of an edit really does hold the view still.
      this.dragging = handler(() => [this._gl.dragPan, this._gl.dragRotate, this._gl.touchPitch],
        () => !!(this._gl.isMoving() && this._gl.dragPan && this._gl.dragPan.isActive && this._gl.dragPan.isActive()),
        () => this._dragMoved || this.dragging.moving());
      this.doubleClickZoom = handler(() => this._gl.doubleClickZoom);
      this.boxZoom = handler(() => this._gl.boxZoom);
      this.scrollWheelZoom = handler(() => this._gl.scrollZoom);
      this.touchZoom = handler(() => this._gl.touchZoomRotate);
      this.keyboard = handler(() => this._gl.keyboard);
      for (const name of ['dragging', 'doubleClickZoom', 'boxZoom', 'scrollWheelZoom', 'touchZoom', 'keyboard']) {
        if (!o[name]) this[name].disable();
      }

      for (const name of Object.keys(PANE_Z)) this.createPane(name);
    },

    /* ---------------------------------------------------------------- what it is made of */

    getContainer() { return this._container; },

    /* ---------------------------------------------------------------- the map's own picture
     * One frame of the map as pixels, at whatever density is asked for: what an export is made of (js/export.js).
     * The frame is read inside the engine's own 'render' event, which is the one moment the drawing buffer still
     * holds what was just drawn - the engine is started without preserveDrawingBuffer, because keeping every frame
     * around costs memory on every frame of every pan for the sake of the few that are ever read.
     * The density is put back whatever happens: a map left at an export's density would go on drawing four times
     * the pixels for the rest of the session.
     * Null where the graphics context is lost, or was on the way: the map then fetches every tile of the view again,
     * and whether they are there is the caller's to look at (whenBack) before it asks for another.
     * `seen` is called as the frame is read: what it finds of the map then is what is in the picture. */
    frame(pixelRatio, waitMs, seen) {
      const lost = this._timesLost;
      if (!this._styleLoaded) return Promise.resolve(null);
      return this.whenDrawn(waitMs === undefined ? 10000 : waitMs).then(() => (this._timesLost === lost ? this._readFrame(pixelRatio, seen) : null));
    },
    /* Everything the map was asked to draw, drawn. A source given new data parses it away from the page and goes on
     * drawing what it had until that comes back, so a frame read in the same breath as a change is a frame of the
     * map as it was - which is how a selection let go of a moment before came out glowing in a picture.
     * The tiles are asked for themselves: after one that failed the engine calls the whole source loaded, and falls
     * idle, whatever else is still on its way. */
    whenDrawn(ms) {
      const gl = this._gl;
      const drawn = () => gl.loaded() && (typeof gl.areTilesLoaded !== 'function' || gl.areTilesLoaded());
      if (typeof gl.loaded !== 'function' || drawn()) return Promise.resolve();
      return new Promise(resolve => {
        const over = () => { clearTimeout(timer); gl.off('idle', look); resolve(); };
        const look = () => { if (drawn()) over(); };
        const timer = setTimeout(over, ms > 0 ? ms : 0); // a tile that never comes must not hold a picture for ever
        gl.on('idle', look);
      });
    },
    // (null: the context was lost before there was a frame)
    _readFrame(pixelRatio, seen) {
      const gl = this._gl;
      const was = typeof gl.getPixelRatio === 'function' ? gl.getPixelRatio() : null;
      const want = pixelRatio > 0 ? pixelRatio : was;
      // The density is forced for the length of one frame and then let go of again. Changing it resizes the engine,
      // which the app would otherwise hear as the map moving - autosave, the data layers, every "the view changed"
      // round, twice per picture, for a map that has not moved at all. So both resizes are kept quiet.
      let forced = false;
      this._silent++;
      const back = () => {
        if (forced) this._putPixelRatioBack();
        this._silent--;
      };
      return new Promise((resolve, reject) => {
        let done = false;
        const lost = () => { if (!done) { done = true; gl.off('render', read); resolve(null); } };
        const read = () => {
          if (done) return;
          const canvas = gl.getCanvas();
          if (contextLost(canvas)) { lost(); return; } // (the page is only told of it a moment later)
          done = true;
          gl.off('webglcontextlost', lost);
          try {
            const out = kit.DomUtil.create('canvas');
            out.width = canvas.width;
            out.height = canvas.height;
            out.getContext('2d').drawImage(canvas, 0, 0);
            if (seen) seen();
            resolve(out);
          } catch (e) { reject(e); }
        };
        try {
          gl.once('render', read);
          gl.once('webglcontextlost', lost);
          if (want !== was && typeof gl.setPixelRatio === 'function') { forced = true; gl.setPixelRatio(want); }
          gl.triggerRepaint();
        } catch (e) { done = true; reject(e); }
      }).then(
        canvas => { back(); return canvas; },
        e => { back(); throw e; }
      );
    },
    /* The map follows the screen's own density again.
     *
     * Not by setting it back to the number it was answering with: the engine has one setting for "this density,
     * whatever the screen does" and no way to ask whether one was ever given, so handing it that number leaves the
     * setting in place - and the map would go on drawing for the density of the screen it was exported on, through
     * a move to another monitor or a change of browser zoom. Giving it nothing is what takes the setting away, and
     * this file is the only thing that ever gives it one.
     */
    _putPixelRatioBack() {
      const gl = this._gl;
      if (typeof gl.setPixelRatio === 'function') { try { gl.setPixelRatio(undefined); } catch (e) { /* gone */ } }
    },
    // The largest picture this device will draw, in pixels each way: a backing store past it is refused by the
    // graphics driver, so a resolution that would ask for one is never offered (js/export.js). The engine is built
    // to the same number (maxCanvasSize above), so what is offered is what is really drawn.
    maxFramePixels() {
      try {
        const canvas = this._gl.getCanvas();
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        const n = gl && Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
        return n > 0 ? Math.max(4096, Math.min(n, FRAME_CAP)) : framePixels(this._container.ownerDocument);
      } catch (e) { return framePixels(this._container.ownerDocument); }
    },


    // What is drawn on the map hears a pointer event before the map does: a marker above the map
    // (js/mapkit/html.js), then the objects the engine draws (js/mapkit/draw.js). A hook answers true when the event
    // was that object's and the map is not to hear it as one of its own; they are asked in the order they were
    // added, and the first that answers true ends it.
    onPointer(fn) { if (typeof fn === 'function') this._pointerHooks.push(fn); return this; },

    /* ---------------------------------------------------------------- the stack of what the engine draws
     * Every layer the engine is given goes in a slot, and the slots are the stack: the base map at the bottom, the
     * relief shading on it, the project and the data over both, the selection glow over all of it. A caller names its
     * slot rather than the layer it wants to sit under, because the things that stack change at different moments - a base map is
     * swapped long after a project has been drawn, and it must still land underneath it, not on top of everything.
     * `before` picks a place inside the slot (js/mapkit/draw.js keeps its panes in order that way).
     * The order is kept here rather than read back from the engine: reading it means serializing the whole style,
     * and a pane of a large project is rebuilt layer by layer. */

    addEngineLayer(spec, slot, before) {
      const at = Math.max(0, SLOTS.indexOf(slot));
      let anchor = before && this._gl.getLayer(before) ? before : null;
      if (!anchor) {
        for (const id of this._layerStack) if (this._layerSlot[id] > at) { anchor = id; break; }
      }
      // The engine first: a layer it refuses is in no slot and in no stack, so a second try is not told that the
      // layer is already there and the stack never holds the name of something that was never added.
      this._gl.addLayer(spec, anchor || undefined);
      this._layerSlot[spec.id] = at;
      const i = anchor ? this._layerStack.indexOf(anchor) : -1;
      if (i < 0) this._layerStack.push(spec.id); else this._layerStack.splice(i, 0, spec.id);
      return this;
    },
    removeEngineLayer(id) {
      if (this._gl.getLayer(id)) this._gl.removeLayer(id);
      const i = this._layerStack.indexOf(id);
      if (i >= 0) this._layerStack.splice(i, 1);
      delete this._layerSlot[id];
      return this;
    },
    // The engine's own layers, bottom to top, as this file put them there. A test reads the order of what is drawn
    // from this rather than from the page, because what the engine draws is no part of the page (js/testhooks.js).
    engineLayers() { return this._layerStack.slice(); },

    // Whether the base map really is underneath everything the map draws. Only the stack can answer it, and a test
    // asks it rather than naming a layer of the engine's (js/testhooks.js).
    baseMapUnderneath() {
      let seen = false;
      for (const id of this._layerStack) {
        if (this._layerSlot[id] <= SLOTS.indexOf('base')) { if (seen) return false; }
        else seen = true;
      }
      return true;
    },

    // The engine itself. js/mapkit/ only: nothing above this folder may reach it (tests/parity.test.js).
    engine() { return this._gl; },
    cornerFor(position) { return this._corners.corners[position] || null; },

    // Work that can only be done once the engine's style is up, which is a frame or two after the map is made - and
    // the app sets its base map before that. Done at once when the style is already up, so nothing is ever deferred
    // by a frame for no reason.
    //
    // "Up" is the style itself being parsed. It is not the engine's own isStyleLoaded(), which also answers no while
    // any source still has a tile in flight - so asking that would turn the switch to another base map into a no-op
    // whenever tiles happened to be loading, which is most of the time.
    //
    // It goes down again with a lost graphics context: the engine then has no style at all, and what comes back is the
    // style of the moment of the loss. A change made to the engine meanwhile throws or is forgotten, so everything
    // that changes it - base map, relief, drawing, labels - comes through here, waits, and is done in the order it was
    // asked for once the style is back. Asked twice, each of them must do by then what is wanted by then.
    whenStyleReady(fn) {
      if (this._styleLoaded) fn();
      else this._styleWaiting.push(fn);
      return this;
    },
    styleReady() { return this._styleLoaded; },
    _styleUp() {
      this._styleLoaded = true;
      this._styleAway = null;
      const waiting = this._styleWaiting;
      this._styleWaiting = [];
      // one that fails must not cost the map the others
      for (const fn of waiting) { try { fn(); } catch (e) { console.warn('GenGIS: a change to the map failed', e); } }
    },
    // The context is lost. The engine has just put a copy of its style aside, to begin again from - but lost a second
    // time before that copy was parsed, it puts an empty one there and would never draw again. So it is given the
    // whole one back. (tests/lostcontext.test.js looks the name up in the vendored engine)
    _styleGone() {
      const copy = this._gl._lostContextStyle;
      if (copy && copy.style) this._styleAway = copy;
      else {
        // (its pictures are in the new one all the same, and only there: the engine empties the ones it began again with)
        this._styleAway = { style: this._styleAway ? this._styleAway.style : EMPTY_STYLE(), images: (copy && copy.images) || {} };
        this._gl._lostContextStyle = this._styleAway;
      }
      // Resized between the loss and this moment, it has read a drawing buffer of nothing at all as the most the card
      // will give, and the map would come back one pixel wide. (it finds the real limit again when it is resized)
      const most = this._gl._maxCanvasSize;
      if (most && !(most[0] > 1 && most[1] > 1)) {
        const side = framePixels(this._container.ownerDocument);
        this._gl._maxCanvasSize = [side, side];
      }
      this._styleLoaded = false;
      this._timesLost++;
    },
    // How often the graphics context has been lost.
    timesLost() { return this._timesLost; },
    // Resolves once the engine can be drawn with; rejects if its context is not coming back.
    whenBack() {
      if (this._styleLoaded) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const over = () => { this.off('enginelost', over); reject(new Error('The map can no longer be drawn. Reload the page and try again.')); };
        if (this._engineOver) { over(); return; }
        this.on('enginelost', over);
        this.whenStyleReady(() => { this.off('enginelost', over); resolve(); });
      });
    },

    // The class is the pane's name as a class of the kit's own: 'markerPane' is mb-marker-pane, and a pane the app
    // names itself ('mb-adsb') is mb-adsb-pane - the same names css/app.css has always styled, under this prefix.
    createPane(name, container) {
      const base = String(name).replace(/Pane$/, '').replace(/^mb-/, '');
      const pane = this._panes[name] = this._panes[name] ||
        kit.DomUtil.create('div', 'mb-pane mb-' + base + '-pane', container || this._gl.getCanvasContainer());
      if (PANE_Z[name]) pane.style.zIndex = PANE_Z[name];
      return pane;
    },
    getPane(name) { return typeof name === 'string' ? this._panes[name] : name; },

    /* ---------------------------------------------------------------- where it is looking */

    // The center as the engine holds it: after a pan across the antimeridian its longitude keeps counting past 180,
    // and the arithmetic below needs that number, while everything above gets the place wrapped into [-180, 180]
    // (which is what the previous library's worldCopyJump gave, and what a project file holds).
    _rawCenter() { const c = this._gl.getCenter(); return latLng(c.lat, c.lng); },
    getCenter() { return this._rawCenter().wrap(); },
    getZoom() { return toAppZoom(this._gl.getZoom()); },
    getMinZoom() { return toAppZoom(this._gl.getMinZoom()); },
    getMaxZoom() { return toAppZoom(this._gl.getMaxZoom()); },
    getSize() { return point(this._size.x, this._size.y); },

    // The upright box around what is on screen: the four corners of the map's own element, which flat and north-up
    // are the two it has always been (the other two add nothing), and turned or tilted are four different places.
    getBounds() {
      const [nw, ne, se, sw] = this.viewCorners();
      const b = latLngBounds(sw, ne);
      b.extend(nw);
      b.extend(se);
      return b;
    },
    // Those four places, from the top left on round. Where the ground stands up they are those of its lowest: a hill
    // in a corner of the screen hides what is behind it, but the view goes on to the sides of it.
    viewCorners() {
      const s = this._size, at = this._ground ? p => this._ground.low(point(p)) : p => this.containerPointToLatLng(p);
      return [[0, 0], [s.x, 0], [s.x, s.y], [0, s.y]].map(at);
    },
    // The ground to load and to draw on for this view: the same box, whole. Nothing on the screen is outside it, so
    // no strip of the map is left without its data. It needs no cap because the tilt has one (MAX_PITCH): at the
    // greatest tilt the view reaches 2.4 screens past the middle, and the box is about 7 flat screens of ground (up
    // to 14 on a tall phone turned a corner to the north) - what a flat view shows a level and a half or two farther
    // out. A tilt allowed closer to the horizon would need a cap here. What makes a request for every piece of the
    // box holds itself to the pieces really on the screen (js/datalayers.js, cellsInView).
    viewBounds() { return this.getBounds(); },
    // The box this view would cover were it flat and north-up: the same place and zoom, whatever the camera does.
    flatBounds() {
      if (!this.getBearing() && !this.getPitch()) return this.getBounds();
      const z = this.getZoom(), half = this.getSize().divideBy(2), c = kit.project(this._rawCenter(), z);
      return latLngBounds(kit.unproject(c.subtract(half), z), kit.unproject(c.add(half), z));
    },

    // Where the camera is looking from: the compass direction at the top of the screen, and how far it is tilted
    // off straight down.
    getBearing() { return this._gl.getBearing(); },
    getPitch() { return this._gl.getPitch(); },
    camera() { return { bearing: this._gl.getBearing(), pitch: this._gl.getPitch() }; },
    // The angle the page must turn something by for it to lie on the ground the way the map does (the map turns
    // clockwise, so the ground turns back).
    screenAngle() { const bearing = this._gl.getBearing(); return bearing === 0 ? 0 : -bearing; },
    // Turning and tilting it, as a move of its own: instant unless an animation was asked for, like setView.
    setCamera(camera, options) {
      camera = camera || {};
      options = options || {};
      const to = {};
      if (camera.bearing !== undefined && camera.bearing !== null) to.bearing = +camera.bearing;
      if (camera.pitch !== undefined && camera.pitch !== null) to.pitch = Math.max(0, Math.min(MAX_PITCH, +camera.pitch));
      if (options.animate === true) this._gl.easeTo(extend({ duration: 400 }, to));
      else this._gl.jumpTo(to);
      this._writeBearing();
      return this;
    },
    /* The press being answered, or null where there is none.
     *
     * A press is the one being made, or the one that has just ended: a menu raised by the page lands on the far
     * side of the mouse-up on some systems. Anything older than that belongs to no menu at all - a menu asked for
     * by the keyboard (Shift+F10, the menu key) or by a long press of a finger must not be read against whatever
     * the mouse last did.
     */
    PRESS_MEMORY: 700,
    pressNow() {
      const p = this._press;
      if (!p) return null;
      return p.down || Date.now() - p.ended < this.PRESS_MEMORY ? p : null;
    },
    // Whether that press moved further than a click: what tells a drag from a click, for everything that has to
    // decide at the end of a press (the map's menu below, and the one something drawn on the page over the map
    // opens, js/mapkit/html.js). True of a drag that turned the map and of one that did not.
    pressDragged() { const p = this.pressNow(); return !!(p && wasDrag(p)); },
    // What the pointer was over when the button went down: the element the menu belongs to.
    pressTarget() { const p = this.pressNow(); return p ? p.target : null; },
    // Once the button that is down comes up - at once if none is. What holds a menu until the end of a press that
    // may still turn into a drag: the page raises its menu before the drag on one system and after it on another,
    // and only at the end is it known how far the hand went.
    whenPressEnds(fn) {
      if (this._press && this._press.down) (this._pressEnders = this._pressEnders || []).push(fn);
      else fn();
      return this;
    },
    // Whether the press that is ending moved the camera. What tells a right-drag that turned the map from a plain
    // right-click that must open a menu.
    cameraDragged() { return this._cameraDragged; },
    maxPitch() { return MAX_PITCH; },
    _writeBearing() {
      const deg = Math.round(this._gl.getBearing() * 10) / 10;
      if (deg === this._bearingWritten) return;
      this._bearingWritten = deg;
      this._container.style.setProperty('--mb-bearing', deg + 'deg');
    },

    isMoving() { return !!(this._gl.isMoving() || this._gl.isZooming() || this._gl.isRotating()); },

    /* ---------------------------------------------------------------- places and pixels
     * One formula, in one place: a place is a pixel of the world at the app's zoom (js/mapkit/geo.js), the view's own
     * top-left corner is the pixel origin, and a screen position is the difference. Flat and north-up that is what
     * the engine draws, to the pixel; when the camera can turn, _screen is where it starts asking the engine. */

    project(ll, zoom) { return kit.project(ll, zoom === undefined ? this.getZoom() : zoom); },
    unproject(p, zoom) { return kit.unproject(p, zoom === undefined ? this.getZoom() : zoom); },
    getPixelWorldBounds(zoom) {
      const s = kit.scale(zoom === undefined ? this.getZoom() : zoom);
      return { getSize: () => point(s, s) };
    },
    // The world pixel the top-left corner of the map shows, on the pixel grid: the previous library rounded it, and
    // everything the app measures in screen pixels is measured from it (js/scaletool.js, the status line under the
    // pointer, js/elevation.js), so an unrounded origin would move every one of those by up to half a pixel - which
    // at a middling zoom is several meters of ground.
    getPixelOrigin() {
      return kit.project(this._rawCenter(), this.getZoom())._subtract(this.getSize().divideBy(2))._round();
    },
    _screen(ll) { return kit.project(ll, this.getZoom())._subtract(this.getPixelOrigin()); },

    // Where a place is on screen, and the place a pixel of the screen is: the one pair everything that edits by hand
    // uses (js/edit/). Neither of the two older answers will do for a drag - project/unproject above are pixels of
    // the whole world at a zoom and not of the screen at all, and latLngToContainerPoint rounds to whole pixels,
    // which at a middling zoom is several meters of ground per step. These are unrounded and they are each other's
    // inverse. Turned or tilted the ground is no longer a plane on screen, so the engine answers instead - and where
    // the ground stands up, what it stands at (js/mapkit/terrain.js, _ground).
    toScreen(ll) {
      if (this.getBearing() || this.getPitch()) {
        if (this._ground) return this._ground.project(latLng(ll));
        const p = this._gl.project(toLngLat(ll));
        return point(p.x, p.y);
      }
      return this._screen(latLng(ll));
    },
    fromScreen(p) {
      const q = point(p);
      if (this.getBearing() || this.getPitch()) {
        if (this._ground) return this._ground.unproject(q);
        const ll = this._gl.unproject([q.x, q.y]);
        return latLng(ll.lat, ll.lng);
      }
      return kit.unproject(q.add(this.getPixelOrigin()), this.getZoom());
    },

    // The screen as it would be with the camera at the same bearing and center but flat: the ground as a plane,
    // in pixels, turned the way the map is turned. An edit that is a similarity of the ground - scaling a shape,
    // turning it, dragging a box corner - is done in these, because on a tilted screen the same edit in screen
    // pixels is not a similarity at all. Flat they are toScreen and fromScreen themselves, pixel for pixel.
    toPlane(ll) {
      if (!this.getBearing()) return this._screen(latLng(ll)); // north-up: the plane is the screen, the same number
      const half = this.getSize().divideBy(2);
      return turn(this._screen(latLng(ll)).subtract(half), -this.getBearing()).add(half);
    },
    fromPlane(p) {
      const q = point(p);
      if (!this.getBearing()) return kit.unproject(q.add(this.getPixelOrigin()), this.getZoom());
      const half = this.getSize().divideBy(2);
      const flat = turn(q.subtract(half), this.getBearing()).add(half);
      return kit.unproject(flat.add(this.getPixelOrigin()), this.getZoom());
    },

    // A pixel of the screen on that plane, and a pixel of the plane on the screen. Flat and north-up they are the
    // same pixel and the same number - which is what lets everything that measures on the ground (js/scaletool.js,
    // js/shapes.js, the circle's own label in js/tools.js) work in one place and still move a flat map by the very
    // numbers it always did.
    // `level`: a place whose height the pixel is read at, whatever hill it shows (fromLevel).
    planeOf(p, level) {
      const q = point(p);
      if (!this.getBearing() && !this.getPitch()) return q;
      return this.toPlane(level ? this.fromLevel(q, level) : this.fromScreen(q));
    },
    // The place under a pixel were the ground level, at the height it has at `at` or at the middle of the map. On standing
    // ground two pixels beside each other may be a kilometer apart, across a crest: what is measured by the pixel -
    // the scale bar, a pull at a handle - is measured on this.
    fromLevel(p, at) { return this._ground ? this._ground.level(point(p), at && latLng(at)) : this.fromScreen(p); },
    screenOf(p) {
      const q = point(p);
      if (!this.getBearing() && !this.getPitch()) return q;
      return this.toScreen(this.fromPlane(q));
    },

    // The older pair, which round to whole pixels: a grid line, a label's box, the status line. Turned or tilted
    // they go the same way toScreen does, so a click's latlng is the ground under the pointer and not where that
    // pixel would have been on a north-up map.
    latLngToLayerPoint(ll) {
      if (this.getBearing() || this.getPitch()) return this.toScreen(ll)._round();
      return kit.project(ll, this.getZoom())._round()._subtract(this.getPixelOrigin());
    },
    layerPointToLatLng(p) {
      if (this.getBearing() || this.getPitch()) return this.fromScreen(p);
      return kit.unproject(point(p).add(this.getPixelOrigin()), this.getZoom());
    },
    // Nothing is slid under the map between frames (the engine redraws instead), so a layer pixel and a container
    // pixel are the same pixel.
    containerPointToLayerPoint(p) { return point(p); },
    layerPointToContainerPoint(p) { return point(p); },
    latLngToContainerPoint(ll) { return this.latLngToLayerPoint(ll); },
    containerPointToLatLng(p) { return this.layerPointToLatLng(p); },

    mouseEventToContainerPoint(e) {
      const r = this._container.getBoundingClientRect();
      return point(e.clientX - r.left, e.clientY - r.top);
    },
    mouseEventToLayerPoint(e) { return this.mouseEventToContainerPoint(e); },
    mouseEventToLatLng(e) { return this.containerPointToLatLng(this.mouseEventToContainerPoint(e)); },

    distance(a, b) { return kit.distance(a, b); },

    /* ---------------------------------------------------------------- moving it */

    setView(center, zoom, options) {
      options = options || {};
      const to = { center: toLngLat(center) };
      const z = zoom === undefined || zoom === null ? null : this._limitZoom(zoom);
      if (z !== null) to.zoom = toEngineZoom(z);
      // Instant unless an animation was asked for: the view is where it was put by the time this returns, which is
      // what the app, a project being opened and the tests all expect.
      if (options.animate === true) this._gl.easeTo(extend({ duration: 250 }, to));
      else this._gl.jumpTo(to);
      this._zoomAim = z; // (after the move: starting one ends the one before it, which clears the aim)
      return this;
    },
    panTo(center, options) {
      options = options || {};
      if (options.animate === false) this._gl.jumpTo({ center: toLngLat(center) });
      else this._gl.easeTo({ center: toLngLat(center), duration: 250 });
      return this;
    },
    // The view moved by so many pixels: what brings a bubble or a marker that has the keyboard into view.
    panBy(offset, options) {
      const p = point(offset);
      options = options || {};
      if (options.animate === false) this._gl.panBy([p.x, p.y], { duration: 0 });
      else this._gl.panBy([p.x, p.y], { duration: 250 });
      return this;
    },
    setZoom(zoom, options) {
      options = options || {};
      const z = this._limitZoom(zoom);
      if (options.animate === false) this._gl.jumpTo({ zoom: toEngineZoom(z) });
      else this._gl.easeTo({ zoom: toEngineZoom(z), duration: 250, chosen: true }); // (over hills by as much as on a flat map: js/mapkit/terrain.js)
      this._zoomAim = z; // where the map is going (set after the move: see setView)
      return this;
    },
    // The + and - buttons step to the next whole level, wherever the wheel has left the map between two: a whole
    // level shows its own tiles, unscaled. They count from the zoom a running animation is going to, not from the
    // frame being drawn, so two quick presses are two levels - as they were with the previous library.
    _aimZoom() { return this._zoomAim !== null ? this._zoomAim : this.flatZoom ? this.flatZoom() : this.getZoom(); },
    zoomIn(delta, options) { return this.setZoom(Math.floor(this._aimZoom() + 1e-6) + (delta || this.options.zoomDelta), options); },
    zoomOut(delta, options) { return this.setZoom(Math.ceil(this._aimZoom() - 1e-6) - (delta || this.options.zoomDelta), options); },

    fitBounds(bounds, options) {
      options = options || {};
      const b = latLngBounds(bounds);
      if (!b || !b.isValid()) return this;
      // The bearing has to be said: asked for a box without one, the engine works out the camera for a north-up
      // view and turns the map back to north on the way there. (Tilted, the zoom it picks is the one a flat view
      // would need: the far side has room to spare, and a box as wide as the screen runs off both sides at the
      // bottom of it.)
      const opts = { duration: options.animate === false ? 0 : 250, bearing: this.getBearing() };
      if (options.maxZoom !== undefined) opts.maxZoom = toEngineZoom(options.maxZoom);
      const pad = options.padding || options.paddingTopLeft;
      if (pad) opts.padding = { left: pad[0], right: pad[0], top: pad[1], bottom: pad[1] };
      this._gl.fitBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]], opts);
      this._zoomAim = null; // the engine works out this zoom itself: + and - count from the map again
      return this;
    },
    // The zoom that box would be looked at from, without going there.
    getBoundsZoom(bounds, inside, padding) {
      const b = latLngBounds(bounds);
      if (!b || !b.isValid()) return this.getZoom();
      const opts = { bearing: this.getBearing() };   // the same box fills a differently shaped screen when turned
      if (padding) opts.padding = { left: padding[0], right: padding[0], top: padding[1], bottom: padding[1] };
      const cam = this._gl.cameraForBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]], opts);
      if (!cam || typeof cam.zoom !== 'number') return this.getZoom();
      return this._limitZoom(inside ? Math.ceil(toAppZoom(cam.zoom)) : Math.floor(toAppZoom(cam.zoom) / this.options.zoomSnap) * this.options.zoomSnap);
    },
    _limitZoom(zoom) { return Math.max(this.getMinZoom(), Math.min(this.getMaxZoom(), zoom)); },

    // The engine's own camera rule, replaced (the engine's transformConstrain option, which it applies to every
    // camera it is given - the first one included).
    //
    // MapLibre's rule will not show the world smaller than the map is tall: below about zoom 1.5 on a tall window it
    // quietly zooms back in and re-centers on the equator, so a project saved looking at the whole world
    // ({ lat: 20, lng: 10, zoom: 1 }) opened at { lat: 0, zoom: 1.55 } - and was saved that way, with the view the
    // user had chosen gone. The previous library let the world sit small in the middle of the window, and a
    // project's view must come back as it was saved, so the only limits kept are the two that mean something: the
    // map's own zoom range, and the latitude Web Mercator ends at (the kit's own cutoff, js/mapkit/geo.js, which is
    // inside the engine's).
    //
    // Nothing else of the engine's rule is lost today: the rest of it held the center inside maxBounds and inside a
    // longitude range, and the app sets neither (no maximum bounds, and the world is drawn in copies). Whoever adds
    // one puts that part back here.
    _constrainCamera(center, zoom) {
      const max = kit.MAX_LATITUDE;
      const lat = Math.max(-max, Math.min(max, center.lat));
      return {
        center: lat === center.lat ? center : new window.maplibregl.LngLat(center.lng, lat),
        zoom: Math.max(this._zoomLimits.min, Math.min(this._zoomLimits.max, +zoom))
      };
    },

    // The map's element has changed size (the side panel, a phone turned over, presenter mode). The engine watches
    // for that itself; this is for the moments the app knows about before any observer fires.
    invalidateSize() { this._gl.resize(); return this; },

    // The deepest and shallowest level the map may go to: the base map's own range, as the previous library took it
    // from its tile layer.
    setZoomRange(minZoom, maxZoom) {
      // The kit's own copy first: the camera rule above holds the camera to it, and the engine applies that rule
      // while it is being told the new range.
      this._zoomLimits = { min: clampEngineZoom(toEngineZoom(minZoom)), max: clampEngineZoom(toEngineZoom(maxZoom)) };
      this._gl.setMinZoom(this._zoomLimits.min);
      this._gl.setMaxZoom(this._zoomLimits.max);
      this.fire('zoomlevelschange');
      return this;
    },

    /* ---------------------------------------------------------------- what is on it */

    // What is on the map, in the shape js/mapkit/model.js is written against (the contract at the top of that file,
    // which tests/mapkitmodel.test.js drives through a stub of this). Nothing is drawn yet - the model keeps
    // geometry and style and draws nothing - so this is what makes "is it on the map?" answerable while the renderer
    // is still to come.
    addLayer(layer) {
      if (!layer) return this;
      // Only something the model made: anything else would be put on the map and never drawn, which is the kind of
      // mistake that shows up much later and somewhere else entirely.
      if (!layer._layerAdd) throw new Error('The provided object is not a layer');
      if (this.hasLayer(layer)) return this;
      this._layers[kit.stamp(layer)] = layer;
      layer._mapToAdd = this;
      if (layer.beforeAdd) layer.beforeAdd(this); // its last chance to ask the map for anything before it is on it
      if (layer.getAttribution && this.attributionControl) this.attributionControl.addAttribution(layer.getAttribution());
      layer._layerAdd({ target: this });
      return this;
    },
    // In the order the contract sets out: what is taken off still knows its map while it is told, because a tip
    // closes itself on its object's 'remove' and can only do that while the object still has one.
    //
    // (There is no "waiting to be added" here, as the library had: this map is ready the moment it exists - its
    // view is set in the constructor - so nothing is ever held back, and nothing has to be dropped silently.)
    removeLayer(layer) {
      if (!layer) return this;
      const id = kit.stamp(layer);
      if (!this._layers[id]) return this;
      layer.onRemove(this);
      if (layer.getAttribution && this.attributionControl) this.attributionControl.removeAttribution(layer.getAttribution());
      delete this._layers[id];
      this.fire('layerremove', { layer });
      layer.fire('remove');
      layer._map = null;
      layer._mapToAdd = null;
      return this;
    },
    hasLayer(layer) { return !!layer && !!this._layers[kit.stamp(layer)]; },
    eachLayer(method, context) { for (const id in this._layers) method.call(context, this._layers[id]); return this; },

    addControl(control) { control.addTo(this); return this; },
    removeControl(control) { control.remove(); return this; },

    // A bubble on the map: putting it on the map is what opens it, and only one is open at a time (the model's own
    // rule, which isPopupOpen() reads).
    openPopup(popup, latlng, options) {
      if (!popup || !popup.openOn) return this;
      if (latlng) popup.setLatLng(latlng);
      if (options) kit.setOptions(popup, options);
      popup.openOn(this);
      return this;
    },
    closePopup(popup) {
      if (popup) popup.close();
      else if (this._popup) this._popup.close();
      return this;
    },

    remove() {
      this.fire('unload');
      this._gl.remove();
      return this;
    },

    /* ---------------------------------------------------------------- the engine's events, in the app's words */

    _readSize() {
      const el = this._gl.getCanvasContainer ? this._gl.getCanvasContainer() : this._container;
      return { x: el.clientWidth || this._container.clientWidth, y: el.clientHeight || this._container.clientHeight };
    },
    _relaySize() {
      // The engine calls every resize a movement, whoever asks for it (the app, or its own watch on the element).
      // The app hears of the map in its new frame (move, moveend, resize), but nothing has set off: what closes when
      // the map starts to move, the menu of an object that has just opened the side panel, stays (see _relayEvents).
      const resize = this._gl.resize;
      this._gl.resize = (...args) => {
        this._resizing = true;
        try { return resize.apply(this._gl, args); } finally { this._resizing = false; }
      };
      this._gl.on('resize', () => {
        this._size = this._readSize();
        if (!this._silent) this.fire('resize', { newSize: this.getSize() });
      });
    },

    // A pointer event as the app reads one. The place is worked out by this file's own projection rather than taken
    // from the engine, so that a click, the status line and an object's position can never disagree by a pixel.
    _pointerEvent(e) {
      const containerPoint = e.point ? point(e.point.x, e.point.y) : this.mouseEventToContainerPoint(e.originalEvent);
      return {
        latlng: this.containerPointToLatLng(containerPoint),
        containerPoint,
        layerPoint: containerPoint,
        originalEvent: e.originalEvent
      };
    },

    /* The menu a right-click opens, which is the app's own and never the browser's.
     *
     * Not the engine's event: the engine holds a contextmenu until the button comes up and then drops it if any of
     * its handlers ran during that press - and a handler runs whether or not it moved anything, so a right-click
     * with a pixel or two of hand movement opened no menu at all while the map sat still. The rule here is the one
     * the rest of the app uses: moved less than CLICK_PX, it was a click, and a click opens the menu.
     *
     * The event is held until the button comes up, because a right press raises contextmenu before the drag on one
     * platform and after it on another, and only at the end is it known how far the hand went.
     *
     * The button comes up wherever the hand has got to - over the side panel as well as over the map - so the whole
     * page is listened to for the end of a press, and for how far it went.
     */
    _relayMenu() {
      const host = this._gl.getCanvasContainer();
      // How far the hand has moved since the button went down, read from the page itself rather than from the
      // engine: the engine stops passing a move on the moment one of its own handlers has taken the press, which
      // is exactly the press this has to measure.
      this._press = null;
      host.addEventListener('mousedown', e => {
        this._pressStarts({ x: e.clientX, y: e.clientY, far: 0, down: true, ended: 0, target: e.target, button: e.button });
      }, true);
      const measure = e => {
        const p = this._press;
        if (p && p.down) p.far = Math.max(p.far, Math.hypot(e.clientX - p.x, e.clientY - p.y));
      };
      window.addEventListener('mousemove', measure, true);
      const released = e => {
        const p = this._press;
        // The button that went down, or no button left down at all: Firefox on a Mac calls Ctrl and a press the right
        // button, and its release the left one where Ctrl was let go of first.
        if (!p || !p.down || (e.button !== p.button && e.buttons !== 0)) return;
        measure(e);
        p.end = { x: e.clientX, y: e.clientY };
        this._pressEnds();
      };
      window.addEventListener('mouseup', released, true);
      window.addEventListener('pointerup', released, true);
      // Taken away from the hand rather than let go of (a pen's press the browser took over, another window coming
      // up): it is over, and what waited for its end never happens.
      const broken = () => { this._pressEnders = null; this._pressEnds(); };
      window.addEventListener('pointercancel', broken, true);
      window.addEventListener('blur', broken); // (the window's own: a box in the page losing the keyboard does not bubble)
      // Windows raises the menu where the button comes up. Where that is off the map, the end of a right-drag is no
      // right-click on whatever is there: not on a layer of the side panel, nor the browser's own menu. One menu for one
      // drag, and none once a button has gone down again, wherever: that one's menu is its own. (The place is about the
      // same and not equal: a release is told in parts of a pixel where the screen is scaled, a menu in whole ones.)
      window.addEventListener('mousedown', () => { if (this._press) this._press.end = null; }, true);
      window.addEventListener('contextmenu', e => {
        const p = this.pressNow();
        if (!p || !p.end || p.button !== 2 || !wasDrag(p) || host.contains(e.target) ||
          Math.abs(e.clientX - p.end.x) >= 1 || Math.abs(e.clientY - p.end.y) >= 1) return;
        p.end = null;
        e.preventDefault();
        e.stopPropagation();
      }, true);
      const open = e => {
        const press = this.pressNow();
        if (press && wasDrag(press)) return; // a right-drag: it turned the map, and it opens nothing
        const ev = this._pointerEvent({ originalEvent: e });
        // What was under the pointer when the button went down, not where the hand ended up: the menu belongs to
        // what was pressed. (The event itself is handed on as it is, so the menu opens where the pointer is.)
        if (press) {
          ev.containerPoint = this.mouseEventToContainerPoint({ clientX: press.x, clientY: press.y });
          ev.layerPoint = ev.containerPoint;
          ev.latlng = this.containerPointToLatLng(ev.containerPoint);
        }
        // Whatever is drawn under the pointer takes it first, exactly as it takes every other press (onPointer):
        // a shape's own menu comes from there, and only bare map reaches the map's.
        for (const hook of this._pointerHooks) if (hook('contextmenu', ev) === true) return;
        this.fire('contextmenu', ev);
      };
      host.addEventListener('contextmenu', e => {
        if (e._stopped) return;      // something drawn on the map, or a piece of furniture over it, took it first
        e.preventDefault();          // the app's menu or none: never the browser's own, anywhere on the map
        // Held while the button is still down (the page raises its menu before the drag on one system and after it
        // on another): only at the end is it known how far the hand went. Raised by the keyboard - Shift+F10, the
        // menu key - or by a long press of a finger, there is no press to wait for and it opens at once.
        this.whenPressEnds(() => open(e));
      });
    },
    // A press begins (null: a finger's, which is no press here). Whatever still waited for the end of the one before
    // it is dropped: it must not happen at the end of a press it has nothing to do with.
    _pressStarts(press) { this._pressEnders = null; this._press = press; },
    _pressEnds() {
      const p = this._press;
      if (p && p.down) { p.down = false; p.ended = Date.now(); }
      const enders = this._pressEnders;
      this._pressEnders = null;
      if (enders) for (const fn of enders) fn();
    },

    /* The engine holds the first wheel event after a pause for 40 ms, to see from the next one whether it is a wheel
     * or a trackpad, so every zoom by the wheel began late. Where the event says it is a wheel, the engine is told so
     * before it reads it. The two fields are its scroll handler's own and are in no documentation (`_type` and
     * `_lastWheelEventTime` in vendor/maplibre/maplibre-gl-csp.js; tests/mapkitmap.test.js fails if a later engine
     * has no such fields): an engine that stopped reading them would hold the first notch again, and nothing more.
     * Everything after the first event of a gesture, and every event of a trackpad, is left to the engine. */
    _startWheelAtOnce() {
      let last = -Infinity;
      this._gl.getCanvasContainer().addEventListener('wheel', e => {
        const now = performance.now(), first = now - last > WHEEL_PAUSE;
        last = now;
        const zoom = this._gl.scrollZoom;
        if (!first || !zoom || !isNotch(e)) return;
        zoom._type = 'wheel';
        zoom._lastWheelEventTime = now;
      }, { capture: true, passive: true });
    },

    _relayEvents() {
      this._relayMenu();
      const pointer = ['click', 'dblclick', 'mousemove', 'mousedown', 'mouseup', 'mouseout', 'mouseover'];
      for (const type of pointer) {
        this._gl.on(type, e => {
          // Anything the furniture over the map has already handled is not an event on the map
          // (kit.DomEvent.stopPropagation marks it).
          if (e.originalEvent && e.originalEvent._stopped) return;
          const ev = this._pointerEvent(e);
          // Whatever is drawn under the pointer takes it first, and it only goes on to the map if that object lets
          // it (see onPointer).
          for (const hook of this._pointerHooks) if (hook(type, ev) === true) return;
          this.fire(type, ev);
        });
      }
      const plain = ['movestart', 'move', 'moveend', 'zoomstart', 'zoom', 'zoomend', 'dragstart', 'drag', 'dragend',
        'rotatestart', 'rotate', 'rotateend', 'pitchstart', 'pitch', 'pitchend', 'load', 'idle'];
      // A move the app never made is not a move it hears about: reading a picture of the map at another density
      // resizes the engine twice, and a resize is a movestart and a moveend to it (see _readFrame).
      const quiet = new Set(['movestart', 'move', 'moveend', 'zoomstart', 'zoom', 'zoomend']);
      for (const type of plain) this._gl.on(type, () => {
        if ((this._silent && quiet.has(type)) || (this._resizing && type === 'movestart')) return;
        this.fire(type);
      });
      // The previous library redrew everything on a 'viewreset'; the engine's own redraw is the end of a zoom.
      this._gl.on('zoomend', () => this.fire('viewreset'));
    }
  });

  kit.Map = KitMap;
  kit.map = (el, options) => new KitMap(el, options);
  kit.ZOOM_OFFSET = ZOOM_OFFSET;
  kit.toEngineZoom = toEngineZoom;
  kit.toAppZoom = toAppZoom;
})(window.MB);
