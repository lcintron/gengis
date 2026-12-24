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
 * The camera is locked flat and north-up (no rotation, no tilt), but every screen position already goes through one
 * place (_screen below) and the facade already answers getBearing, getPitch, screenAngle and viewBounds, so that
 * lifting the lock later is one change here and not thirty above.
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

  // The engine's lowest and highest zoom, as it will take them.
  const ENGINE_MIN = -2, ENGINE_MAX = 24;
  const clampEngineZoom = z => Math.max(ENGINE_MIN, Math.min(ENGINE_MAX, z));

  // One of the engine's own handlers, behind the names the app switches them by. `moved` and `moving` are what the
  // kit asks the map's own drag about: whether a press has already moved the view, so that the click ending a drag
  // is not taken for a click on what was under it.
  function handler(get, isMoving) {
    return {
      enable() { const h = get(); if (h) h.enable(); return this; },
      disable() { const h = get(); if (h) h.disable(); return this; },
      enabled() { const h = get(); return !!(h && h.isEnabled()); },
      moved: isMoving || (() => false),
      moving: isMoving || (() => false)
    };
  }

  // The panes: positioned boxes inside the map's element, in the order and at the heights the app has always drawn
  // in. Nothing is drawn in them yet (js/mapkit/pending.js says which areas are still to come), but they are made so
  // that what is drawn later lands where it always did.
  const PANE_Z = { tilePane: 200, overlayPane: 400, shadowPane: 500, markerPane: 600, tooltipPane: 650, popupPane: 700 };

  // The slots a layer of the engine's own can be in, bottom to top (addEngineLayer): the base map, what the app
  // draws over it, and the selection glow over all of it.
  const SLOTS = ['base', 'draw', 'top'];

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
        style: { version: 8, sources: {}, layers: [] },
        attributionControl: false,       // the credits are the kit's own control (js/mapkit/control.js)
        zoomSnap: o.zoomSnap,            // a wheel notch is a quarter level
        fadeDuration: o.fadeDuration,
        renderWorldCopies: true,
        // The camera is flat and north-up, and stays there until the rotation work (M10).
        dragRotate: false, pitchWithRotate: false, rollEnabled: false, touchPitch: false, maxPitch: 0,
        refreshExpiredTiles: false,      // a tile is refreshed by the service worker's own rules, not by the engine
        validateStyle: false
      });
      this._gl.keyboard.disableRotation();
      this._gl.touchZoomRotate.disableRotation();
      // An animation that has finished (or been taken over) is no longer going anywhere: the next + or - counts
      // from the map itself again.
      this._gl.on('zoomend', () => { this._zoomAim = null; });

      // A tile that will not load must never put its address anywhere: a provider's key can be in it. The engine's
      // own error channel is read and dropped here, counted and nothing more.
      this._tileErrors = 0;
      this._gl.on('error', () => { this._tileErrors++; });

      // Whether the engine's style is parsed, and what is waiting for it (see whenStyleReady).
      this._styleLoaded = false;
      this._styleWaiting = [];
      this._gl.on('load', () => {
        this._styleLoaded = true;
        const waiting = this._styleWaiting;
        this._styleWaiting = [];
        for (const fn of waiting) fn();
      });

      this._size = this._readSize();
      this._pointerHooks = [];
      this._layerStack = [];           // the engine's own layers, bottom to top, as this file put them there
      this._layerSlot = {};            // and which slot each of them is in
      this._layers = {};
      this._panes = {};
      this._corners = kit.makeCorners(container);
      this._relaySize();
      this._relayEvents();

      // The handlers, by the names the app switches them by.
      this.dragging = handler(() => this._gl.dragPan, () => !!(this._gl.isMoving() && this._gl.dragPan && this._gl.dragPan.isActive && this._gl.dragPan.isActive()));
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

    // What is drawn on the map hears a pointer event before the map does: a marker above the map
    // (js/mapkit/html.js), then the objects the engine draws (js/mapkit/draw.js). A hook answers true when the event
    // was that object's and the map is not to hear it as one of its own; they are asked in the order they were
    // added, and the first that answers true ends it.
    onPointer(fn) { if (typeof fn === 'function') this._pointerHooks.push(fn); return this; },

    /* ---------------------------------------------------------------- the stack of what the engine draws
     * Every layer the engine is given goes in a slot, and the slots are the stack: the base map at the bottom, the
     * project and the data over it, the selection glow over all of it. A caller names its slot rather than the
     * layer it wants to sit under, because the two things that stack change at different moments - a base map is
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
    // Whether the base map really is underneath everything the map draws. Only the stack can answer it, and a test
    // asks it rather than naming a layer of the engine's (js/testhooks.js).
    baseMapUnderneath() {
      let seen = false;
      for (const id of this._layerStack) {
        if (this._layerSlot[id] === 0) { if (seen) return false; }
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
    // "Up" is the style itself being parsed, which the engine announces once and never takes back (nothing here ever
    // replaces the style). It is not the engine's own isStyleLoaded(), which also answers no while any source still
    // has a tile in flight - so asking that would turn the switch to another base map into a no-op whenever tiles
    // happened to be loading, which is most of the time.
    whenStyleReady(fn) {
      if (this._styleLoaded) fn();
      else this._styleWaiting.push(fn);
      return this;
    },
    styleReady() { return this._styleLoaded; },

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

    getBounds() {
      const s = this._size;
      return latLngBounds(this.containerPointToLatLng([0, s.y]), this.containerPointToLatLng([s.x, 0]));
    },
    // The same box, capped: with the camera flat and north-up it is the view itself, and when the camera can be
    // turned or tilted it will be the smallest upright box the view fits in, never more than the whole world.
    viewBounds() { return this.getBounds(); },

    // Flat and north-up today, and the three questions the rotation work will answer differently.
    getBearing() { return this._gl.getBearing(); },
    getPitch() { return this._gl.getPitch(); },
    screenAngle() { const bearing = this._gl.getBearing(); return bearing === 0 ? 0 : -bearing; },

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

    latLngToLayerPoint(ll) { return kit.project(ll, this.getZoom())._round()._subtract(this.getPixelOrigin()); },
    layerPointToLatLng(p) { return kit.unproject(point(p).add(this.getPixelOrigin()), this.getZoom()); },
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
      else this._gl.easeTo({ zoom: toEngineZoom(z), duration: 250 });
      this._zoomAim = z; // where the map is going (set after the move: see setView)
      return this;
    },
    // The + and - buttons step to the next whole level, wherever the wheel has left the map between two: a whole
    // level shows its own tiles, unscaled. They count from the zoom a running animation is going to, not from the
    // frame being drawn, so two quick presses are two levels - as they were with the previous library.
    _aimZoom() { return this._zoomAim === null ? this.getZoom() : this._zoomAim; },
    zoomIn(delta, options) { return this.setZoom(Math.floor(this._aimZoom() + 1e-6) + (delta || this.options.zoomDelta), options); },
    zoomOut(delta, options) { return this.setZoom(Math.ceil(this._aimZoom() - 1e-6) - (delta || this.options.zoomDelta), options); },

    fitBounds(bounds, options) {
      options = options || {};
      const b = latLngBounds(bounds);
      if (!b || !b.isValid()) return this;
      const opts = { duration: options.animate === false ? 0 : 250 };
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
      const cam = this._gl.cameraForBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]],
        padding ? { padding: { left: padding[0], right: padding[0], top: padding[1], bottom: padding[1] } } : undefined);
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

    // A bubble on the map. Nothing is drawn yet (js/mapkit/pending.js, area "markers"), so a popup put on the map is
    // on it and nothing more - which is what the model's one-at-a-time rule and isPopupOpen() read, and what the
    // renderer will draw from.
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
      this._gl.on('resize', () => { this._size = this._readSize(); this.fire('resize', { newSize: this.getSize() }); });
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

    _relayEvents() {
      const pointer = ['click', 'dblclick', 'mousemove', 'mousedown', 'mouseup', 'mouseout', 'mouseover', 'contextmenu'];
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
      const plain = ['movestart', 'move', 'moveend', 'zoomstart', 'zoom', 'zoomend', 'dragstart', 'drag', 'dragend', 'load', 'idle'];
      for (const type of plain) this._gl.on(type, () => this.fire(type));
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
