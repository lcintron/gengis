/* GenGIS map kit - the things the map shows that are made of HTML: markers, icons, texts, labels, tips and bubbles.
 *
 * js/mapkit/model.js holds what each of these is - its place, its options, its events, what it belongs to, whether it
 * is open - and draws nothing. This file is the drawing: it extends those same classes, so every module that makes a
 * marker, a divIcon, a tooltip or a popup goes on making them exactly as it did (user pins, icon markers, pinned
 * images, texts, name and measurement labels, place names, grid labels, the search pin, the location beam, aircraft,
 * vessels, drones, the points of a data layer) and now sees them on screen.
 *
 * Each one is an element in its pane with the markup, the classes and the stacking it has always had: the pane's
 * z-index, then the object's own zIndexOffset over its screen row, so that a marker further south covers one further
 * north. An icon's size and anchor, and a tip's direction and offset, are worked out by the same arithmetic as before.
 *
 * ---------------------------------------------------------------- how they are placed
 * Everything follows the engine's 'render' - one listener for all of it, never one each - with transforms, and the
 * arithmetic is the engine's own: flat and north-up it is the one linear formula the engine draws its tiles with (so
 * nothing can drift against the base map by a pixel), and the moment the camera is turned or tilted it is the
 * engine's projection itself. Positions are not rounded: a whole pixel per frame is exactly the jitter a pan would
 * show.
 *
 * A pan of a flat map moves every place on the ground by the same pixels, so it is not shared out: the panes take it
 * whole, one transform each, and the elements in them stay as they are - two thousand of them cost what one does.
 * What an element's own transform holds is therefore its place in its pane: the pixel it had for the camera
 * everything was last placed at (_frame), which is what every later frame is read against. Never the camera the
 * movement began with, which is a frame older. The panes keep what they took when the pan is over - nothing has to
 * be put back - until a zoom, a turn, a tilt, or any movement of a tilted map, which move each place differently:
 * then the panes are square again and every element is placed by itself. (While the map moves it is an animation that
 * holds a pane there, not its style: see slidePane.)
 * So nothing outside this file reads a place on screen from an element's transform alone; its box answers that.
 *
 * Only the panes are drawn as layers of the browser's own. An element with a layer to itself (translate3d) is one
 * more thing for the browser to lay over the map on every frame the map draws, moved or not, and two thousand of
 * them are most of a phone's frame; the pane's one layer holds them all. What that costs is that the browser keeps,
 * for each layer, the area where a touch or a wheel is the map's (the engine takes both), and adding up two thousand
 * boxes scattered over a pane takes it longer still. So every pane has a sheet under everything in it - nothing to
 * see and nothing to press (.mb-pane-sheet in css/app.css), as large as what is shown - and with that the area is one
 * box from the start.
 *
 * An element well outside the view is hidden until it comes back, and not placed while it is: a project of thousands
 * of labels then costs one comparison each, not a style write. Hidden and not taken out of the page, because what is
 * drawn in it still has to be measurable - a text's box is sized from the words in it, and a project load styles
 * every text it holds, wherever the view happens to be. While a pan runs nobody asks: a map at rest shows a wider
 * ring around the view than it needs (SPARE_PAD), and only when the pan has used that up are they all asked again -
 * those that stay as they are, are not written to, so nothing is seen of it.
 *
 * ---------------------------------------------------------------- pointers and the keyboard
 * One dispatcher, on the engine's canvas container, finds what was pressed by walking up from the element the event
 * reached - exactly as the previous library did, and with the same rules: a click on an object is the object's and
 * not the map's, 'mousedown', 'mouseup' and 'mousemove' always reach the map as well (which is why the map can still
 * be panned from a marker), a right-click's own menu is suppressed, and an object that is being dragged does not
 * also report the click that ends the drag. A marker's drag starts on the marker itself and keeps the press from the
 * engine, so dragging a marker never pans the map.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit;
  const { DomUtil, DomEvent, point, latLng, stamp, extend } = kit;

  // How far outside the view an element is always shown, in px. Beyond it nothing is drawn and nothing is measured.
  const OFF_SCREEN_PAD = 256;
  // And how much further out they are shown ahead of a pan: how far the map can go before they are all asked again.
  const SPARE_PAD = 256;
  // The panes are put square again after this many px of panning, so that their pixels stay small numbers.
  const FAR_SHIFT = 32768;

  /* ---------------------------------------------------------------- where everything is placed
   * The map keeps one list of what it draws as HTML. Each of them answers _mbPlace(project, view) - a place to a
   * pixel of its pane, and what of those pixels is on screen and what is shown (_htmlView) - and is free to do
   * nothing if it has no element yet. */

  /* The camera's projection: a place to a pixel of the map's element.
   *
   * Flat, the ground is a plane on the screen however the map is turned, so the whole pass is arithmetic over the
   * Web Mercator pixel of each place:
   *   - north up, the plane is the map's own: the middle of the view is the middle of the element.
   *   - turned, it is that plane turned about the middle. The turn is read off the engine itself - the center and
   *     two points a tile apart from it, three projections for the whole pass - rather than built from the bearing
   *     here, so whatever the engine does with the camera is what the elements follow.
   * Tilted, the ground is no longer a plane on screen and only the engine can answer, so it is asked per element
   * (or the ground itself, where it stands up: js/mapkit/terrain.js).
   *
   * What comes back is that camera and the two questions asked of it: where a place is (project), and how far the
   * ground has moved on the screen since (shift) - which has an answer only while the camera has done nothing but pan
   * over a flat map. */
  const TILE = 256;
  function cameraFrame(map) {
    const gl = map.engine(), size = map.getSize(), center = map._rawCenter();
    const zoom = map.getZoom(), bearing = gl.getBearing(), pitch = gl.getPitch();
    const direct = ll => {
      if (map._ground) return map.toScreen(ll);
      const p = latLng(ll), s = gl.project([p.lng, p.lat]);
      return point(s.x, s.y);
    };
    // The same camera but for the place it looks at (a map of another size has its middle somewhere else).
    const panned = () => {
      const s = map.getSize();
      return map.getZoom() === zoom && gl.getBearing() === bearing && gl.getPitch() === pitch && s.x === size.x && s.y === size.y;
    };
    if (pitch !== 0) {
      return {
        project: direct,
        shift() {
          if (!panned()) return null;
          const c = map._rawCenter();
          return c.lat === center.lat && c.lng === center.lng ? { x: 0, y: 0 } : null;
        }
      };
    }
    const origin = kit.project(center, zoom);
    const moved = () => origin.subtract(kit.project(map._rawCenter(), zoom)); // on the map's own plane
    if (bearing === 0) {
      const corner = origin.subtract(size.divideBy(2));
      return { project: ll => kit.project(ll, zoom)._subtract(corner), shift: () => (panned() ? moved() : null) };
    }
    const mid = direct(center);
    // One tile east and one tile south of the middle, in the map's own plane: where those land says how the plane
    // lies on the screen.
    const east = kit.unproject(origin.add(point(TILE, 0)), zoom), south = kit.unproject(origin.add(point(0, TILE)), zoom);
    const ex = direct(east)._subtract(mid), sy = direct(south)._subtract(mid);
    const ax = ex.x / TILE, ay = ex.y / TILE, bx = sy.x / TILE, by = sy.y / TILE;
    const laid = p => point(p.x * ax + p.y * bx, p.x * ay + p.y * by);
    return {
      project: ll => laid(kit.project(ll, zoom)._subtract(origin))._add(mid),
      shift: () => (panned() ? laid(moved()) : null)
    };
  }

  // A shift as the page is told it: to the thousandth of a pixel, which no screen can show and which keeps a pan of
  // whole pixels a pan of whole pixels (the arithmetic alone leaves -49.9999999998 behind).
  const fine = v => Math.round(v * 1000) / 1000 || 0;

  kit.Map.include({
    /* The map listens for pointers from the moment it exists, not from the first thing it draws as HTML: what a
     * press finds is not only the objects drawn as elements - a shape or a label the engine draws is found through
     * this too (_somethingAt), and a map that draws nothing as an element still has to answer a press. */
    _htmlStart() {
      if (this._htmlOn) return;
      this._htmlOn = true;
      this._htmlDrawn = new Set();
      this._htmlEach = new Set();          // those that are asked on every frame of a pan as well (a tip that picks its side)
      this._htmlPanes = new Map();         // the panes that hold any of it, which are what a pan moves, and their sheets
      this._htmlShift = { x: 0, y: 0 };    // how far they have been moved since everything was placed
      this._htmlAsked = { x: 0, y: 0 };    // how far they had been when everything was last asked whether it is in view,
      this._htmlPad = OFF_SCREEN_PAD;      // how far outside the view it was shown then,
      this._htmlBox = null;                // and the box, in the panes' pixels, that comes to
      this._frame = null;                  // the camera everything was placed at (cameraFrame)
      this._targets = this._targets || {};
      // One listener for every element there will ever be. The engine fires this once a frame while anything moves.
      this.engine().on('render', () => this._placeHtml());
      // A movement that is stopped where it is has no frame after it: one is asked for, for the panes to rest in.
      const over = () => { for (const pane of this._htmlPanes.keys()) if (pane._mbSlide) { this.engine().triggerRepaint(); return; } };
      for (const type of ['moveend', 'dragend', 'zoomend', 'rotateend', 'pitchend']) this.engine().on(type, over);
      this._htmlEvents();
    },

    _htmlAdd(obj) {
      this._htmlStart();
      this._htmlPane(obj.getPane());
      this._htmlDrawn.add(obj);
      this._placeOne(obj);
    },
    _htmlRemove(obj) { if (this._htmlDrawn) { this._htmlDrawn.delete(obj); this._htmlEach.delete(obj); } },
    // A pane that holds something drawn here, and so moves with a pan from now on. (It carries its transform from
    // the start: a pane given its first one in the middle of a pan has everything in it laid out for it anew.)
    _htmlPane(pane) {
      if (!pane || this._htmlPanes.has(pane)) return;
      const sheet = DomUtil.create('div', 'mb-pane-sheet');
      pane.insertBefore(sheet, pane.firstChild || null);
      this._htmlPanes.set(pane, sheet);
      movePane(pane, this._htmlShift);
      if (this._htmlBox) laySheet(sheet, this._htmlBox);
    },
    // What puts an element of someone else's at the very corner of the map's own element, whatever its pane has
    // taken of a pan (js/mapkit/picture.js measures one there).
    _htmlCorner(pane) {
      const s = this._htmlPanes && this._htmlPanes.has(pane) ? this._htmlShift : { x: 0, y: 0 };
      return moveTo(-s.x || 0, -s.y || 0);
    },

    // A frame the engine has drawn: everything where that frame's camera puts it.
    _placeHtml() {
      if (!this._htmlDrawn) return;
      if (!this.isMoving()) for (const pane of this._htmlPanes.keys()) if (pane._mbSlide) restPane(pane, this._htmlShift);
      if (!this._htmlDrawn.size) return;
      if (this._followCamera()) return;
      // A frame of a map at rest asks everything again, and widens the ring that is shown ahead of the next pan.
      if (!this.isMoving()) this._placeAll(OFF_SCREEN_PAD + SPARE_PAD);
    },

    /* The page brought to the camera as it is now. A pan is the panes'; anything else is every element's own, and so
     * is the pan that has used up the ring of elements shown ahead of it. Answers whether every element was placed. */
    _followCamera() {
      const d = this._frame && this._frame.shift();
      if (!d || Math.abs(d.x) > FAR_SHIFT || Math.abs(d.y) > FAR_SHIFT) {
        this._frame = cameraFrame(this);
        this._movePanes(0, 0);
        this._placeAll(OFF_SCREEN_PAD + (this.isMoving() ? 0 : SPARE_PAD));
        return true;
      }
      const x = fine(d.x), y = fine(d.y), was = this._htmlShift, asked = this._htmlAsked;
      if (x === was.x && y === was.y) return false;
      this._movePanes(x, y);
      if (Math.max(Math.abs(x - asked.x), Math.abs(y - asked.y)) > this._htmlPad - OFF_SCREEN_PAD) {
        this._placeAll(OFF_SCREEN_PAD + SPARE_PAD);
        return true;
      }
      const view = this._htmlView();
      for (const obj of this._htmlEach) obj._mbPlace(this._frame.project, view);
      return false;
    },
    _movePanes(x, y) {
      const s = this._htmlShift;
      if (s.x === x && s.y === y) return;
      this._htmlShift = { x, y };
      const put = this.isMoving() ? slidePane : restPane;
      for (const pane of this._htmlPanes.keys()) put(pane, this._htmlShift);
    },
    // The middle of the view in the panes' pixels as they are now, and the box things are shown in - which stays the
    // one everything was last asked about, so that one object placed in between is judged as the others were.
    _htmlView() { return { middle: this.getSize().x / 2 - this._htmlShift.x, box: this._htmlBox }; },
    _placeAll(pad) {
      const s = this._htmlShift, size = this.getSize();
      this._htmlPad = pad;
      this._htmlAsked = s;
      this._htmlBox = { left: -s.x - pad, top: -s.y - pad, right: size.x - s.x + pad, bottom: size.y - s.y + pad };
      for (const sheet of this._htmlPanes.values()) laySheet(sheet, this._htmlBox);
      const project = this._frame.project, view = this._htmlView();
      for (const obj of this._htmlDrawn) obj._mbPlace(project, view);
    },

    // One object placed again now, outside the frame's pass (it was just moved, or its icon was replaced) - for the
    // camera as it is, which may have been moved since the last frame.
    _placeOne(obj) {
      if (!this._htmlOn) return;
      this._followCamera();
      obj._mbPlace(this._frame.project, this._htmlView());
      if (this._ground) this.lookBehind(); // (new, or somewhere else: a hill may be in front of it now)
    },

    // Where on the screen a point object was last placed, if it is hidden for being outside the view (it is not placed
    // while it is). Null: it stands where its place is.
    hiddenAt(obj) {
      if (!obj._mbOff) return null;
      const p = obj._mbPos || { x: 0, y: 0 };
      return point(p.x + this._htmlShift.x, p.y + this._htmlShift.y);
    },

    /* ---------------------------------------------------------------- what was pressed */

    // Whether an object is being dragged: the click that ends a drag belongs to neither the object nor the map.
    _draggableMoved(obj) {
      const o = obj && obj.dragging && obj.dragging.enabled() ? obj : this;
      return !!(o.dragging && typeof o.dragging.moved === 'function' && o.dragging.moved());
    },

    // The engine's box zoom sits out this one press: it is switched off before the engine's own handlers see the
    // press, so it never arms, and switched on again once the press has been dealt with. Only if it was on: a tool
    // that has switched it off keeps it off.
    _skipBoxZoom() {
      const gl = this.engine();
      if (!gl.boxZoom || !gl.boxZoom.isEnabled()) return;
      gl.boxZoom.disable();
      setTimeout(() => { if (this._gl) gl.boxZoom.enable(); }, 0);
    },

    // Whether anything of the app's is under this pointer event: an object the map draws as HTML, or one the
    // renderer drew (js/mapkit/draw.js). The bare map answers no.
    _somethingAt(e) {
      if (this._findEventTargets(e, 'click').targets.length) return true;
      return !!(this.drawnAt && this.drawnAt(this.mouseEventToContainerPoint(e)));
    },

    // Every object that would hear this event, nearest first: up from the element the event reached to the map's own
    // canvas container. A hover event stops at the first one, and never fires when the pointer only moved between an
    // object and something inside it.
    _findEventTargets(e, type) {
      const targets = [], hover = type === 'mouseout' || type === 'mouseover';
      const known = this._targets || {};
      let el = e.target || e.srcElement, dragging = false;
      while (el) {
        const target = known[stamp(el)];
        if (target && (type === 'click' || type === 'preclick') && this._draggableMoved(target)) { dragging = true; break; }
        if (target && target.listens(type, true)) {
          if (hover && !outsideTarget(el, e)) break;
          targets.push(target);
          if (hover) break;
        }
        if (el === this._htmlHost) break;
        el = el.parentNode;
      }
      return { targets, dragging };
    },

    // The event as the app reads one, fired on what was pressed. A point object answers with its own place rather
    // than the pointer's, which is what the previous library did and what the app's handlers expect. Returns whether
    // the map must not hear this one.
    _fireDOMEvent(e, type, withMap) {
      if (type === 'click') {
        /* A bubble closes on the click before the click, and the object the bubble belongs to is what stops that one
         * (see Popup below). The pass is made with a copy of the event, so that stopping the preclick leaves the
         * click itself alone: the object still hears the click that opened its bubble. */
        const pre = extend({}, e);
        pre.type = 'preclick';
        this._fireDOMEvent(pre, 'preclick', true);
      }
      const found = this._findEventTargets(e, type);
      const targets = found.targets.slice();
      if (withMap && !found.dragging && this.listens(type, true)) targets.push(this);
      // A click that ends a drag is nobody's: not the object's, and not the map's either.
      if (!targets.length) return found.dragging;
      if (type === 'contextmenu') DomEvent.preventDefault(e);

      const first = targets[0], data = { originalEvent: e };
      if (type !== 'keypress' && type !== 'keydown' && type !== 'keyup') {
        const ownPlace = !!first.getLatLng && (!first._radius || first._radius <= 10);
        data.containerPoint = ownPlace ? this.latLngToContainerPoint(first.getLatLng()) : this.mouseEventToContainerPoint(e);
        data.layerPoint = data.containerPoint;
        data.latlng = ownPlace ? first.getLatLng() : this.containerPointToLatLng(data.containerPoint);
      }
      // An object that keeps its mouse events to itself (a marker, by default) is the end of the line for the five
      // the previous library let it keep; a press, a release and a move always go on to the map.
      let kept = false;
      for (const target of targets) {
        target.fire(type, data, true);
        if (e._stopped) { kept = true; break; }
        if (target !== this && target.options.bubblingMouseEvents === false && BUBBLING.indexOf(type) !== -1) { kept = true; break; }
      }
      return kept;
    },

    _htmlEvents() {
      const host = this._htmlHost = this.engine().getCanvasContainer();
      /* A press inside the map leaves the keyboard on the map, as it did before. The browser gives a press the
       * nearest element above it that can hold the keyboard: the engine's canvas can, so a press on the bare map
       * leaves it there, but a marker, a label, a text or a picture is an element of its own with nothing focusable
       * above it, and such a press used to take the keyboard off the map altogether - with it, Escape (which closes
       * an open bubble, below) and the engine's own arrow keys. This element can hold it now: not a stop on the way
       * round with Tab (the canvas is that), but the one the browser falls back to, and the one the engine listens
       * for keys on. A press on something that takes the keyboard itself - a box in a bubble, a text being written
       * in - still gives it to that, because the browser gives it to the nearest one. */
      host.tabIndex = -1;
      // Before the engine's own handlers, which sit on this same element: whatever an object takes is marked as
      // taken (js/mapkit/map.js drops a marked event instead of firing it on the map), and everything else is left
      // to the engine, so a press on a marker still pans the map as it always did.
      for (const type of DOM_TYPES) {
        host.addEventListener(type, e => {
          const el = e.target;
          if (!el) return;
          // A piece of furniture over the map (a bubble, a legend) has asked for its clicks: the map hears nothing.
          if (type === 'click' && clickDisabled(el, host)) { markStopped(e); return; }
          /* Shift and a press arms the engine's box zoom, and the engine then swallows the click that ends it
           * however short the press was - so Shift and a click, which is how the app adds an object to what is
           * selected, would never arrive at all. The press itself has to go on as it is (a drawn shape hears its
           * click from the engine, and a text's own box reads the press); it is the box zoom that is left out of
           * this one press, and switched on again as soon as the press has been dealt with. A press on the bare
           * map arms it as before, so Shift and a drag still zooms to a box. */
          if (type === 'mousedown' && e.shiftKey && e.button === 0 && this._somethingAt(e)) this._skipBoxZoom();
          /* A menu over something the page draws on the map - a pin, a text, a label - is held until the press
           * ends, and dropped if that press was a drag: a right-drag that turns the map must leave no menu behind,
           * wherever it happened to start. The same rule as the map's own menu (js/mapkit/map.js, _relayMenu), and
           * the browser's own menu is kept away either way. */
          if (type === 'contextmenu' && !e._mbHeld && this._findEventTargets(pressed(this, e), 'contextmenu').targets.length) {
            // The press as it was, kept: by the time it is answered the page's own event is long over, and what the
            // menu belongs to is what the button went down on.
            const held = { _mbHeld: true, type, target: (this.pressTarget && this.pressTarget()) || e.target, clientX: e.clientX, clientY: e.clientY,
              shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, button: e.button,
              preventDefault() {}, stopPropagation() {} };
            markStopped(e);
            DomEvent.preventDefault(e);
            this.whenPressEnds(() => { if (!this.pressDragged()) this._fireDOMEvent(held, 'contextmenu'); });
            return;
          }
          // Pressed on bare map and let go of over an object: the menu is not that object's but the map's, which has
          // the same rule for a drag (js/mapkit/map.js, _relayMenu).
          if (type === 'contextmenu' && pressed(this, e) !== e) return;
          if (!this._fireDOMEvent(e, type)) return;
          markStopped(e);
          // A double-click an object kept for itself must not also zoom the map. The engine's own handler sits on
          // this element in the bubbling phase, so stopping here is what keeps it from running at all.
          if (type === 'dblclick') { e.stopPropagation(); DomEvent.preventDefault(e); }
        }, true);
      }
    }
  });

  // The five the previous library let an object keep to itself; a press, a release and a move always reach the map.
  const BUBBLING = ['click', 'dblclick', 'mouseover', 'mouseout', 'contextmenu'];
  const DOM_TYPES = ['click', 'dblclick', 'mousedown', 'mouseup', 'mouseover', 'mouseout', 'mousemove', 'contextmenu',
    'keypress', 'keydown', 'keyup'];

  // A piece of furniture inside the map that has asked for its clicks (kit.DomEvent.disableClickPropagation).
  function clickDisabled(el, host) {
    while (el && el !== host) { if (el._mbDisableClick) return true; el = el.parentNode; }
    return false;
  }
  function markStopped(e) { e._stopped = true; if (e.originalEvent) e.originalEvent._stopped = true; }
  // The event as the press that began it: what the button went down on, where the page has told the map
  // (js/mapkit/map.js). A menu raised by the keyboard or by a finger has no such press and is read as it is.
  function pressed(map, e) {
    const target = map.pressTarget && map.pressTarget();
    return target && target !== e.target ? Object.assign({}, e, { target }) : e;
  }
  // Whether the pointer really left the object, or only crossed into something drawn inside it.
  function outsideTarget(el, e) {
    let related = e.relatedTarget;
    if (!related) return true;
    try { while (related && related !== el) related = related.parentNode; } catch (err) { return false; }
    return related !== el;
  }

  /* ---------------------------------------------------------------- what makes an object clickable */

  kit.Layer.include({
    addInteractiveTarget(el) {
      const map = this._map;
      if (map) { map._htmlStart(); map._targets[stamp(el)] = this; }
      return this;
    },
    removeInteractiveTarget(el) {
      if (this._map && this._map._targets) delete this._map._targets[stamp(el)];
      return this;
    },
    // Nothing is placed unless it draws something; each class that does says so.
    _mbPlace() {}
  });

  /* ---------------------------------------------------------------- icons
   * An icon says what a marker's element is made of. Its size, its anchor and its classes are read exactly as they
   * were: a size of null leaves the element to size itself (a place name, a grid label), [0, 0] gives it no box at
   * all and lets what is inside it overflow (a name label), and no anchor means the middle of the size. */

  kit.Icon.include({
    createIcon(old) { return this._mbIcon('icon', old); },
    createShadow(old) { return this._mbIcon('shadow', old); },
    _mbIcon(which, old) {
      const url = this._getIconUrl(which);
      if (!url) {
        if (which === 'icon') throw new Error('iconUrl not set in Icon options (see the docs).');
        return null;
      }
      const img = old && old.tagName === 'IMG' ? old : document.createElement('img');
      img.src = url;
      this._mbStyles(img, which);
      if (this.options.crossOrigin || this.options.crossOrigin === '') img.crossOrigin = this.options.crossOrigin === true ? '' : this.options.crossOrigin;
      return img;
    },
    // The element's classes, its box and how far that box is shifted so the anchor lands on the marker's place.
    _mbStyles(el, which) {
      const o = this.options;
      let sizeOption = o[which + 'Size'];
      if (typeof sizeOption === 'number') sizeOption = [sizeOption, sizeOption];
      const size = sizeOption ? point(sizeOption) : null;
      // No anchor given: the middle of the box, not rounded (which is what the previous library worked out too).
      const anchorOption = (which === 'shadow' && o.shadowAnchor) || o.iconAnchor || (size && size.divideBy(2));
      const anchor = anchorOption ? point(anchorOption) : null;
      el.className = 'mb-marker-' + which + ' ' + (o.className || '');
      if (anchor) { el.style.marginLeft = (-anchor.x) + 'px'; el.style.marginTop = (-anchor.y) + 'px'; }
      if (size) { el.style.width = size.x + 'px'; el.style.height = size.y + 'px'; }
    },
    _getIconUrl(which) { return (kit.Browser.retina && this.options[which + 'RetinaUrl']) || this.options[which + 'Url']; }
  });

  kit.DivIcon.include({
    createIcon(old) {
      const div = old && old.tagName === 'DIV' ? old : document.createElement('div');
      const o = this.options;
      if (o.html && o.html.nodeType) { DomUtil.empty(div); div.appendChild(o.html); }
      else div.innerHTML = o.html !== false && o.html != null ? o.html : '';
      if (o.bgPos) { const p = point(o.bgPos); div.style.backgroundPosition = (-p.x) + 'px ' + (-p.y) + 'px'; }
      this._mbStyles(div, 'icon');
      return div;
    },
    createShadow() { return null; }
  });

  // The library's own marker, which the app never asks for by name but a point of GeoJSON with no styling becomes.
  // Drawn by the kit rather than fetched as two pictures, so no address of a library that is gone is ever requested.
  const DEFAULT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="25" height="41" viewBox="0 0 25 41">' +
    '<path d="M12.5 .5C6 .5 .5 6 .5 12.5c0 9 12 28 12 28s12-19 12-28C24.5 6 19 .5 12.5 .5z" fill="#2e82cb" stroke="#1a4f7e"/>' +
    '<circle cx="12.5" cy="12.5" r="4.5" fill="#fff" fill-opacity=".85"/></svg>';
  kit.Icon.Default.include({
    createIcon(old) {
      const div = old && old.tagName === 'DIV' ? old : document.createElement('div');
      div.innerHTML = DEFAULT_SVG;
      this._mbStyles(div, 'icon');
      return div;
    },
    createShadow() { return null; }
  });

  /* ---------------------------------------------------------------- markers */

  kit.Marker.include({
    /* A marker in a pane below the user's own objects, and simple enough to be one picture, is drawn by the engine
     * instead of by the page (js/mapkit/draw.js, js/mapkit/picture.js): an element is always over a canvas, however
     * low its pane, and a place name or an airport belongs under the shapes a user has drawn. It has no element at
     * all then - getElement answers null - and everything below asks the renderer instead. */
    onAdd(map) {
      if (map.drawing && map.drawing().takes(this)) {
        this._sunk = true;
        map.drawing().add(this);
        return;
      }
      this._initIcon();
      this._map._htmlAdd(this);
    },
    onRemove(map) {
      if (this._sunk) { map.drawing().drop(this); this._sunk = false; this._drawBox = null; return; }
      if (this.dragging && this.dragging.enabled()) { this.options.draggable = true; this.dragging.removeHooks(); }
      delete this.dragging;
      map._htmlRemove(this);
      this._removeIcon();
      this._removeShadow();
    },
    /* The engine was to draw this marker and no picture could be made of it (js/mapkit/picture.js): it leaves the
     * engine's pane and gets the element it would have had. Over the user's shapes, but there. */
    _drawAsElement() {
      if (!this._sunk || !this._map) return;
      this._map.drawing().drop(this);
      this._sunk = false;
      this._drawBox = null;
      this._initIcon();
      if (this._extraClass) DomUtil.addClass(this._icon, this._extraClass);
      this._map._htmlAdd(this);
    },
    getElement() { return this._sunk ? null : this._icon; },
    // Drawn again where it is now (the app calls this after moving one itself).
    update() { if (this._sunk) this._touchDrawing(); else if (this._map) this._map._placeOne(this); return this; },
    // The pane this marker is drawn in is drawn again on the next frame.
    _touchDrawing() { if (this._map && this._map.drawing) this._map.drawing().touch(this._drawPane || this.options.pane || 'markerPane'); },

    /* A class the app puts on a marker to say something about it (js/datalayers.js: the one a click picked out).
     * On an element it is a class; on a marker the engine draws it is part of what the picture is made from, so
     * the picture is made again with it. Either way the stylesheet stays the one place that says what it looks
     * like. */
    toggleClass(name, on) {
      const want = on === undefined ? this._extraClass !== name : !!on;
      const had = this._extraClass === name;
      if (want === had) return this;
      this._extraClass = want ? name : null;
      if (this._sunk) this._touchDrawing();
      else if (this._icon) { if (want) DomUtil.addClass(this._icon, name); else DomUtil.removeClass(this._icon, name); }
      return this;
    },

    _initIcon() {
      const o = this.options;
      // A text is a marker whose element is only the box its words are in: it has no icon of its own, and where the
      // words sit around the point is the text's own anchoring (js/features.js).
      if (o.textMarker && o.icon instanceof kit.Icon.Default) {
        // The box the words sit in is the text's own (js/edit/text.js sizes it, and css/app.css centers it on the
        // place): what this element is, is only the 12 px box a plain div icon has always been, which is what the
        // words are placed around. Sized differently - or not at all - every text in an existing project is drawn
        // a few pixels off where it was drawn before.
        o.icon = new kit.DivIcon({ className: 'mb-text-marker', html: '' });
      }
      const icon = o.icon.createIcon(this._icon);
      let fresh = false;
      if (icon !== this._icon) {
        if (this._icon) this._removeIcon();
        fresh = true;
        if (o.title) icon.title = o.title;
        if (icon.tagName === 'IMG') icon.alt = o.alt || '';
      }
      if (o.keyboard) { icon.tabIndex = '0'; icon.setAttribute('role', 'button'); }
      this._icon = icon;
      if (o.riseOnHover) this.on({ mouseover: this._bringToFront, mouseout: this._resetZIndex });
      // Only on an element that is new here: an icon replaced in place (the style panel does it on every change)
      // keeps the listener it already has.
      if (fresh && o.autoPanOnFocus) DomEvent.on(icon, 'focus', this._panOnFocus, this);

      const shadow = o.icon.createShadow(this._shadow);
      let freshShadow = false;
      if (shadow !== this._shadow) { this._removeShadow(); freshShadow = true; }
      if (shadow) shadow.alt = '';
      this._shadow = shadow;

      if (o.opacity < 1) this._updateOpacity();
      if (fresh) this.getPane().appendChild(this._icon);
      this._initInteraction();
      if (shadow && freshShadow) { const under = this.getPane('shadowPane'); under.appendChild(this._shadow); this._map._htmlPane(under); }
      if (this.options.textMarker) drawTextBox(this);
    },
    _removeIcon() {
      if (this.options.riseOnHover) this.off({ mouseover: this._bringToFront, mouseout: this._resetZIndex });
      if (this.options.autoPanOnFocus) DomEvent.off(this._icon, 'focus', this._panOnFocus, this);
      DomUtil.remove(this._icon);
      this.removeInteractiveTarget(this._icon);
      this._icon = null;
      this._mbZ = null;
      this._mbPos = null;
      // Whether it was hidden for being outside the view goes with the element: the next one starts shown, and
      // without this an object taken off the map and put back while out of view would never be placed again.
      this._mbOff = false;
    },
    _removeShadow() { if (this._shadow) DomUtil.remove(this._shadow); this._shadow = null; },

    _initInteraction() {
      if (!this.options.interactive) return;
      DomUtil.addClass(this._icon, 'mb-interactive');
      this.addInteractiveTarget(this._icon);
      let on = this.options.draggable;
      if (this.dragging) { on = this.dragging.enabled(); this.dragging.disable(); }
      this.dragging = new MarkerDrag(this);
      if (on) this.dragging.enable();
    },

    setIcon(icon) {
      this.options.icon = icon;
      if (this._sunk) this._touchDrawing();
      else if (this._map) { this._initIcon(); this._map._placeOne(this); }
      // A tip hangs from the icon's anchor, and the new icon may have another one.
      if (this._tooltip && this._tooltip._map) this._tooltip._map._placeOne(this._tooltip);
      if (this._popup) this.bindPopup(this._popup, this._popup.options);
      return this;
    },
    setOpacity(opacity) {
      this.options.opacity = opacity;
      if (this._sunk) this._touchDrawing();
      else if (this._map) this._updateOpacity();
      return this;
    },
    _updateOpacity() {
      const o = this.options.opacity;
      if (this._icon) DomUtil.setOpacity(this._icon, o);
      if (this._shadow) DomUtil.setOpacity(this._shadow, o);
    },
    setZIndexOffset(offset) { this.options.zIndexOffset = offset; if (this._map) this._map._placeOne(this); return this; },
    _bringToFront() { this._mbRise = this.options.riseOffset; if (this._map) this._map._placeOne(this); },
    _resetZIndex() { this._mbRise = 0; if (this._map) this._map._placeOne(this); },

    setLatLng(latlng) {
      const oldLatLng = this._latlng;
      this._latlng = latLng(latlng);
      if (this._sunk) this._touchDrawing();
      else if (this._map) this._map._placeOne(this);
      return this.fire('move', { oldLatLng, latlng: this._latlng });
    },

    _mbPlace(project, view) {
      const el = this._icon;
      if (!el) return;
      const p = project(this._latlng), box = view.box;
      let off = p.x < box.left || p.y < box.top || p.x > box.right || p.y > box.bottom;
      // (never the one being written in: a hidden element loses the keyboard)
      if (off && !this._mbOff && typeof document !== 'undefined' && document.activeElement && el.contains && el.contains(document.activeElement)) off = false;
      // Hidden, not taken out of the page: an element with display:none has no size, and a text's box is sized from
      // the words in it the moment it is styled - which happens on every project load, for every object outside the
      // view. Hidden it still lays out and still measures, and it still takes no pointer and paints nothing.
      if (off !== !!this._mbOff) {
        this._mbOff = off;
        el.style.visibility = off ? 'hidden' : '';
        if (this._shadow) this._shadow.style.visibility = off ? 'hidden' : '';
      }
      if (off) return;
      setPos(el, p, this);
      if (this._shadow) setPos(this._shadow, p, null);
      const z = Math.round(p.y) + this.options.zIndexOffset + (this._mbRise || 0);
      if (z !== this._mbZ) { this._mbZ = z; el.style.zIndex = z; }
    },

    // What a tip and a bubble of this marker hang from: the icon's own anchors.
    _getPopupAnchor() { return this.options.icon.options.popupAnchor; },
    _getTooltipAnchor() { return this.options.icon.options.tooltipAnchor; },
    // The keyboard reached the marker: bring it into view, as the previous library did, by its icon's own box.
    _panOnFocus() {
      const map = this._map;
      if (!map) return;
      const o = this.options.icon.options;
      const size = o.iconSize ? point(o.iconSize) : point(0, 0);
      const anchor = o.iconAnchor ? point(o.iconAnchor) : point(0, 0);
      panInside(map, this._latlng, anchor, size.subtract(anchor));
    }
  });

  const moveTo = (x, y) => 'translate3d(' + x + 'px,' + y + 'px,0)';
  function movePane(pane, by) { pane.style.transform = moveTo(by.x, by.y); }
  /* While the map moves, the pane is held by two animations that never run, one across and one down, a pixel to the
   * millisecond, and each step only sets their time. A transform written into the style makes the browser build its
   * list of the page's layers anew, on every frame and for a pane that is a layer already; the same place given by
   * an animation only moves the layer. (A browser that cannot add one animation to another gets the style.) */
  const canSlide = typeof KeyframeEffect === 'function' && 'composite' in KeyframeEffect.prototype;
  function slidePane(pane, by) {
    if (!canSlide) { movePane(pane, by); return; }
    if (!pane._mbSlide) {
      const far = FAR_SHIFT, held = (from, to, composite) => {
        const a = pane.animate([{ transform: from }, { transform: to }], { duration: 2 * far, fill: 'both', composite });
        a.pause();
        return a;
      };
      pane._mbSlide = [held(moveTo(-far, 0), moveTo(far, 0), 'replace'), held(moveTo(0, -far), moveTo(0, far), 'add')];
    }
    pane._mbSlide[0].currentTime = FAR_SHIFT + by.x;
    pane._mbSlide[1].currentTime = FAR_SHIFT + by.y;
  }
  // At rest its place is in the style: a layer held by an animation is not drawn as sharp between two pixels.
  function restPane(pane, by) {
    movePane(pane, by);
    if (!pane._mbSlide) return;
    for (const held of pane._mbSlide) held.cancel();
    pane._mbSlide = null;
  }
  // The sheet under a pane, around everything the pane shows: the box it is shown in, and room for what is drawn
  // around a place at its edge. In whole steps, so that zooming and panning hardly ever change it.
  const SHEET_STEP = 512;
  function laySheet(sheet, box) {
    const down = v => (Math.floor(v / SHEET_STEP) - 1) * SHEET_STEP, up = v => (Math.ceil(v / SHEET_STEP) + 1) * SHEET_STEP;
    const x = down(box.left), y = down(box.top), w = up(box.right) - x, h = up(box.bottom) - y;
    const now = x + ' ' + y + ' ' + w + ' ' + h;
    if (sheet._mbLaid === now) return;
    sheet._mbLaid = now;
    sheet.style.left = x + 'px';
    sheet.style.top = y + 'px';
    sheet.style.width = w + 'px';
    sheet.style.height = h + 'px';
  }

  // One element at one pixel of its pane. Written only when it has really moved, so an idle frame costs nothing.
  function setPos(el, p, owner) {
    const x = p.x, y = p.y;
    if (owner) {
      const was = owner._mbPos;
      if (was && was.x === x && was.y === y) return;
      owner._mbPos = { x, y };
    }
    el.style.transform = 'translate(' + x + 'px,' + y + 'px)'; // (no layer of its own: see the head of this file)
  }

  // Bring a place into view with a margin around it, as the previous library's panInside did.
  function panInside(map, ll, padTopLeft, padBottomRight) {
    const p = map.latLngToContainerPoint(ll), size = map.getSize();
    let dx = 0, dy = 0;
    if (p.x - padTopLeft.x < 0) dx = p.x - padTopLeft.x;
    else if (p.x + padBottomRight.x > size.x) dx = p.x + padBottomRight.x - size.x;
    if (p.y - padTopLeft.y < 0) dy = p.y - padTopLeft.y;
    else if (p.y + padBottomRight.y > size.y) dy = p.y + padBottomRight.y - size.y;
    if (dx || dy) map.panBy([dx, dy], { animate: false });
  }

  /* ---------------------------------------------------------------- dragging a marker
   * The press is taken on the marker itself and kept from the engine, so dragging a marker never pans the map. The
   * place follows the pointer by the offset it was grabbed at, and the three events the app listens for - dragstart,
   * drag, dragend - are fired as they always were, with 'movestart', 'move' and 'moveend' around them. */

  const MarkerDrag = kit.Class.extend({
    initialize(marker) { this._marker = marker; },
    enabled() { return !!this._on; },
    // Whether a drag is under way, or ended so recently that the click it left behind is still to come: that click
    // is nobody's (js/mapkit/html.js, _findEventTargets).
    moved() { return !!this._moved || !!this._justDragged; },
    enable() {
      if (this._on || !this._marker._icon) return this;
      this._on = true;
      this._down = e => this._onDown(e);
      DomEvent.on(this._marker._icon, 'mousedown touchstart', this._down);
      DomUtil.addClass(this._marker._icon, 'mb-marker-draggable');
      return this;
    },
    disable() {
      if (!this._on) return this;
      this._on = false;
      this._stop();
      // A drag that was under way ends here rather than being dropped: an object taken off the map, or a tool that
      // switches dragging off mid-press, must still leave every dragstart with a dragend after it.
      if (this._moved) { this._moved = false; this._marker.fire('moveend').fire('dragend', {}); }
      if (this._marker._icon) {
        DomEvent.off(this._marker._icon, 'mousedown touchstart', this._down);
        DomUtil.removeClass(this._marker._icon, 'mb-marker-draggable');
      }
      return this;
    },
    addHooks() { return this.enable(); },
    removeHooks() { return this.disable(); },

    _onDown(e) {
      const marker = this._marker, map = marker._map;
      if (!map) return;
      const touch = e.type === 'touchstart';
      if (touch ? e.touches.length !== 1 : (e.button !== 0 || e.shiftKey || e.ctrlKey)) return; // (Ctrl or the right button never starts an edit)
      // The press is the marker's: the engine must not pan with it. A touch keeps its default, because that default
      // is the click the browser makes out of a tap, and a tap on a draggable marker has to pick it as before; a
      // touchmove that really drags is what prevents the default (below).
      DomEvent.stopPropagation(e);
      if (!touch) DomEvent.preventDefault(e);
      const at = touch ? e.touches[0] : e;
      this._moved = false;
      this._grab = map.mouseEventToContainerPoint(at).subtract(map.latLngToContainerPoint(marker.getLatLng()));
      this._move = ev => this._onMove(ev);
      this._up = ev => this._onUp(ev);
      DomEvent.on(document, touch ? 'touchmove' : 'mousemove', this._move);
      DomEvent.on(document, touch ? 'touchend touchcancel' : 'mouseup', this._up);
    },
    _onMove(e) {
      const marker = this._marker, map = marker._map;
      const at = e.touches ? e.touches[0] : e;
      if (!at || !map) return;
      DomEvent.preventDefault(e);
      if (!this._moved) {
        this._moved = true;
        this._oldLatLng = marker.getLatLng();
        if (marker.closePopup) marker.closePopup();
        marker.fire('movestart').fire('dragstart');
      }
      const latlng = map.containerPointToLatLng(map.mouseEventToContainerPoint(at).subtract(this._grab));
      marker._latlng = latlng;
      map._placeOne(marker);
      marker.fire('move', { latlng, oldLatLng: this._oldLatLng, originalEvent: e })
        .fire('drag', { latlng, oldLatLng: this._oldLatLng, originalEvent: e });
    },
    _onUp(e) {
      const moved = this._moved;
      this._stop();
      if (!moved) return;
      // The drag is over before anything hears that it is: a handler of dragend that takes the object off the map
      // would otherwise find a drag still under way and be told it ended a second time. The click it left behind is
      // still dropped, by a flag of its own that goes at the end of this frame.
      this._moved = false;
      this._justDragged = true;
      setTimeout(() => { this._justDragged = false; }, 0);
      this._marker.fire('moveend').fire('dragend', { originalEvent: e });
    },
    _stop() {
      if (this._move) DomEvent.off(document, 'mousemove touchmove', this._move);
      if (this._up) DomEvent.off(document, 'mouseup touchend touchcancel', this._up);
      this._move = this._up = null;
    }
  });

  /* ---------------------------------------------------------------- a text, shown
   * A text object is a marker whose element holds the box its words are in. Here is the box: read-only, with the
   * size, the scaling and the turn the project gives it - which is what js/features.js styles and js/testhooks.js
   * reads, through what the marker carries (marker.textBox: the box's element, and what it says).
   * Writing in it is the editor's (js/edit/text.js), which is handed the box at the end of this. */
  function drawTextBox(marker) {
    const el = marker._icon;
    el.classList.add('mb-text-marker');
    // The same box, whatever element the marker is drawn with. A text taken off the map and put back (a hidden
    // layer, an undo, a project rebuilt) is given a new element, and a new box in it would come back empty and
    // unstyled: the app styles a text once, when it is added, and never again.
    let ta = el.querySelector('textarea') || marker._mbTextArea;
    if (ta && ta.parentNode !== el) el.appendChild(ta);
    if (!ta) {
      ta = document.createElement('textarea');
      ta.className = 'mb-text-box'; // (and mb-text-open while it is open for writing: js/edit/text.js)
      ta.readOnly = true;
      ta.rows = 1;
      ta.wrap = 'off'; // a text keeps the lines it was written in: nothing is wrapped for it
      ta.style.whiteSpace = 'pre';
      ta.style.overflow = 'hidden';
      ta.style.userSelect = 'none';
      ta.setAttribute('aria-label', 'Text');
      // A press on a box that cannot be written in is a press on the object, and nothing else: without this the
      // browser puts the caret in it and a drag started on a text pulls a selection through its words. (The press
      // still reaches the map, so the object is picked and the map still pans; the caret goes in at the release
      // instead, from the click, which is js/edit/text.js's.)
      DomEvent.on(ta, 'mousedown', e => { if (ta.readOnly) DomEvent.preventDefault(e); });
      el.appendChild(ta);
    }
    marker._mbTextArea = ta;
    // Every answer is about the box this object has now, never the one it had the first time it was drawn: a text
    // hidden and shown again, or restyled, is given a new element, and a textBox that had closed over the old one
    // would answer for a box no longer on the page (which reads as a text with no words in it).
    marker.textBox = marker.textBox || {
      area: null,
      getText() { return this.area ? this.area.value : ''; },
      setText(v) {
        if (!this.area) return this;
        this.area.value = v == null ? '' : String(v);
        sizeTextArea(this.area);
        return this;
      },
      enable() { return this; },
      disable() { return this; },
      enabled() { return false; }
    };
    marker.textBox.area = ta;
    marker.textBox.setText(marker.options.text || '');
    // Writing in it is the editor's (js/edit/text.js): it puts the rest of `textBox` there - enable, disable, focus -
    // and everything the box tells the app while it is written in. Without it the box is words, and read-only.
    if (MB.edit && MB.edit.text && MB.edit.text.attach) MB.edit.text.attach(marker);
  }
  // The box is as large as the words in it, and never smaller than the box every text has always had. The size is
  // asked of the browser with the box taken down to a pixel, and then:
  //   - it is never under 21 px tall or 16 px wide. The previous drawing plugin held every text to those two, so a
  //     text of 10 or 14 px - which is most of them - has a box of 21 px to this day. Sizing one to its words
  //     instead moves them: the box is placed around the text's own point (js/features.js anchors it, by default
  //     through its middle), so a box 4 px shorter draws its words 2 px lower, in every project ever made.
  //   - the content alone is sized: with box-sizing content-box the padding is added around what is set here, and
  //     the browser's own measurements already hold it - both paddings in the height, only the left one in the
  //     width (and rounded down, hence the pixel). The two floors are read before that, as they were there.
  const LEAST_H = 21, LEAST_W = 16;
  function sizeTextArea(ta) {
    ta.style.height = '1px';
    ta.style.width = '1px';
    const cs = window.getComputedStyle(ta);
    const px = v => parseFloat(v) || 0;
    const content = cs.boxSizing === 'content-box';
    const sw = Math.max(ta.scrollWidth, LEAST_W), sh = Math.max(ta.scrollHeight, LEAST_H);
    const w = sw - (content ? px(cs.paddingLeft) : 0) + 1;
    const h = sh - (content ? px(cs.paddingTop) + px(cs.paddingBottom) : 0);
    ta.style.width = Math.max(1, w) + 'px';
    ta.style.height = Math.max(1, h) + 'px';
  }

  /* ---------------------------------------------------------------- tips and bubbles
   * Both are layers of the map, so being open is being on it; this is what one looks like while it is. The box, its
   * content and where it is placed are here; which object it belongs to, and when it opens and closes, are in
   * js/mapkit/model.js. */

  kit.DivOverlay.include({
    onAdd(map) {
      if (!this._container) this._initLayout();
      this.getPane().appendChild(this._container);
      map._htmlAdd(this);
      this.update(); // content, box, place - and, for a bubble, the map moved so that it can be read whole
      if (this.options.interactive) {
        DomUtil.addClass(this._container, 'mb-interactive');
        this.addInteractiveTarget(this._container);
      }
    },
    onRemove(map) {
      map._htmlRemove(this);
      DomUtil.remove(this._container);
      if (this.options.interactive) {
        DomUtil.removeClass(this._container, 'mb-interactive');
        this.removeInteractiveTarget(this._container);
      }
    },
    getElement() { return this._container; },

    /* Moved, and nothing else. A bubble that follows what it belongs to - an aircraft reporting its position every
     * second or two - is moved many times over while it is read, and anything more than moving it would take the
     * keyboard out of a button in it and lose whatever the reader had selected. What it says is touched by
     * setContent alone (see _updateContent). */
    setLatLng(latlng) {
      this._latlng = latLng(latlng);
      if (this._map) { this._map._placeOne(this); this._adjustPan(); }
      return this;
    },

    // The content and the box again, and then where it goes: hidden while it is measured, so a reader never sees it
    // in the wrong place for a frame.
    update() {
      if (!this._map || !this._container) return;
      this._container.style.visibility = 'hidden';
      this._updateContent();
      this._updateLayout();
      this._map._placeOne(this);
      this._container.style.visibility = '';
      this._adjustPan();
    },
    /* What it says, put into the box - and left alone when it is already what the box says. The app hands a bubble
     * an element of its own and then writes into that element as more is learnt (js/datalayers.js, js/adsb.js) and
     * asks for the box to be measured again: taking that very element out and putting it back would blur a button
     * the reader had reached and drop a selection, for no change at all. */
    _updateContent() {
      if (!this._content) return;
      const node = this._contentNode;
      const content = typeof this._content === 'function' ? this._content(this._source || this) : this._content;
      const same = content === this._shownContent && node.firstChild;
      if (!same) {
        if (typeof content === 'string') node.innerHTML = content;
        else { DomUtil.empty(node); node.appendChild(content); }
        this._shownContent = content;
      }
      this.fire('contentupdate');
    },
    _updateLayout() {},
    _adjustPan() {},
    _getAnchor() { return point(0, 0); }
  });

  kit.Tooltip.include({
    onAdd(map) {
      kit.DivOverlay.prototype.onAdd.call(this, map);
      this.setOpacity(this.options.opacity);
      map.fire('tooltipopen', { tooltip: this });
      if (this._source) { this.addEventParent(this._source); this._source.fire('tooltipopen', { tooltip: this }, true); }
    },
    onRemove(map) {
      kit.DivOverlay.prototype.onRemove.call(this, map);
      map.fire('tooltipclose', { tooltip: this });
      if (this._source) { this.removeEventParent(this._source); this._source.fire('tooltipclose', { tooltip: this }, true); }
    },
    // A tip that is not permanent closes on the click before a click, wherever that click was.
    getEvents() { return this.options.permanent ? {} : { preclick: this.close }; },

    _initLayout() {
      this._contentNode = this._container = DomUtil.create('div', 'mb-tooltip ' + (this.options.className || ''));
      this._container.setAttribute('role', 'tooltip');
      this._container.setAttribute('id', 'mb-tooltip-' + stamp(this));
    },
    // Measured once, here, and not on every frame: a project can hold hundreds of permanent labels.
    _updateLayout() { this._mbW = this._container.offsetWidth; this._mbH = this._container.offsetHeight; },
    setOpacity(opacity) { this.options.opacity = opacity; if (this._container) DomUtil.setOpacity(this._container, opacity); },
    _getAnchor() {
      const a = this._source && this._source._getTooltipAnchor && !this.options.sticky ? this._source._getTooltipAnchor() : [0, 0];
      return point(a || [0, 0]);
    },

    _picksSide() { return !['top', 'bottom', 'center', 'right', 'left'].includes(this.options.direction); },
    // Which side of its place the tip sits on, and how far: the same arithmetic as before, with 'auto' putting it on
    // the side of the view that has the room.
    _mbPlace(project, view) {
      if (!this._container) return;
      const p = project(this._latlng);
      // Measured once and kept, because a project can hold hundreds of permanent labels - but a tip measured while
      // nothing of it was on screen measured nothing, so a width of zero is asked again until it is a real one.
      if (this._mbW === undefined || (!this._mbW && this._container.offsetWidth)) this._updateLayout();
      const w = this._mbW, h = this._mbH;
      // The side it picks for itself is a question of where it is on screen, so a pan asks it on every frame - and so
      // is a tip not measured yet, until it has been.
      if (this._map) { const each = this._map._htmlEach; if (!w || this._picksSide()) each.add(this); else each.delete(this); }
      const offset = point(this.options.offset), anchor = this._getAnchor();
      let direction = this.options.direction, subX, subY;
      if (direction === 'top') { subX = w / 2; subY = h; }
      else if (direction === 'bottom') { subX = w / 2; subY = 0; }
      else if (direction === 'center') { subX = w / 2; subY = h / 2; }
      else if (direction === 'right') { subX = 0; subY = h / 2; }
      else if (direction === 'left') { subX = w; subY = h / 2; }
      else if (p.x < view.middle) { direction = 'right'; subX = 0; subY = h / 2; }
      else { direction = 'left'; subX = w + (offset.x + anchor.x) * 2; subY = h / 2; }
      if (direction !== this._mbDir) {
        const c = this._container;
        for (const d of ['right', 'left', 'top', 'bottom', 'center']) DomUtil.removeClass(c, 'mb-tooltip-' + d);
        DomUtil.addClass(c, 'mb-tooltip-' + direction);
        this._mbDir = direction;
      }
      setPos(this._container, p.subtract(point(subX, subY, true)).add(offset).add(anchor), this);
    }
  });

  kit.Popup.include({
    onAdd(map) {
      kit.DivOverlay.prototype.onAdd.call(this, map);
      // Escape closes the open bubble - but only while the keyboard is on the map or in the bubble itself. Escape
      // in the project name, in the search box or in a dialog belongs to whatever has the keyboard there.
      if (this.options.closeOnEscapeKey !== false) {
        this._onKey = e => { if (e.key === 'Escape' || e.keyCode === 27) this.close(); };
        this._keyHost = map.getContainer();
        DomEvent.on(this._keyHost, 'keydown', this._onKey);
      }
      map.fire('popupopen', { popup: this });
      // A click on the object a bubble belongs to must not close its own bubble.
      if (this._source) { this._source.fire('popupopen', { popup: this }, true); this._source.on('preclick', stopPre); }
    },
    onRemove(map) {
      kit.DivOverlay.prototype.onRemove.call(this, map);
      if (this._onKey) { DomEvent.off(this._keyHost || document, 'keydown', this._onKey); this._onKey = null; this._keyHost = null; }
      map.fire('popupclose', { popup: this });
      if (this._source) { this._source.fire('popupclose', { popup: this }, true); this._source.off('preclick', stopPre); }
    },
    getEvents() {
      const events = {};
      if (this.options.autoClose !== false) events.preclick = this.close;
      if (this.options.keepInView) events.moveend = this._adjustPan;
      return events;
    },

    _initLayout() {
      // The box itself is mb-popup-box, not mb-popup: the app already gives a block of content it puts inside a
      // bubble that class (js/search.js, js/adsb.js, js/datalayers.js), and the two must not style each other.
      const c = this._container = DomUtil.create('div', 'mb-popup-box ' + (this.options.className || ''));
      const wrapper = this._wrapper = DomUtil.create('div', 'mb-popup-content-wrapper', c);
      this._contentNode = DomUtil.create('div', 'mb-popup-content', wrapper);
      DomEvent.disableClickPropagation(c);
      DomEvent.disableScrollPropagation(this._contentNode);
      DomEvent.on(c, 'contextmenu', DomEvent.stopPropagation);
      this._tipContainer = DomUtil.create('div', 'mb-popup-tip-container', c);
      this._tip = DomUtil.create('div', 'mb-popup-tip', this._tipContainer);
      if (this.options.closeButton) {
        const a = this._closeButton = DomUtil.create('a', 'mb-popup-close-button', c);
        a.setAttribute('role', 'button');
        a.setAttribute('aria-label', 'Close popup');
        a.href = '#close';
        a.innerHTML = '<span aria-hidden="true">&#215;</span>';
        DomEvent.on(a, 'click', e => { DomEvent.stop(e); this.close(); });
      }
    },

    _updateLayout() {
      const node = this._contentNode, style = node.style;
      style.width = '';
      style.whiteSpace = 'nowrap';
      let width = node.offsetWidth;
      width = Math.min(width, this.options.maxWidth);
      width = Math.max(width, this.options.minWidth);
      style.width = (width + 1) + 'px';
      style.whiteSpace = '';
      style.height = '';
      const height = node.offsetHeight, max = this.options.maxHeight;
      if (max && max < height) { style.height = max + 'px'; DomUtil.addClass(node, 'mb-popup-scrolled'); }
      else DomUtil.removeClass(node, 'mb-popup-scrolled');
      this._containerWidth = this._container.offsetWidth;
    },

    _mbPlace(project) {
      if (!this._container) return;
      const p = project(this._latlng);
      const offset = point(this.options.offset), anchor = this._getAnchor();
      setPos(this._container, p.add(anchor), this);
      const bottom = this._containerBottom = -offset.y;
      const left = this._containerLeft = -Math.round(this._containerWidth / 2) + offset.x;
      if (bottom !== this._mbBottom) { this._mbBottom = bottom; this._container.style.bottom = bottom + 'px'; }
      if (left !== this._mbLeft) { this._mbLeft = left; this._container.style.left = left + 'px'; }
    },
    _getAnchor() {
      const a = this._source && this._source._getPopupAnchor ? this._source._getPopupAnchor() : [0, 0];
      return point(a || [0, 0]);
    },

    // The whole bubble brought into view, as it always was: the map is moved, never the bubble.
    _adjustPan() {
      if (!this.options.autoPan || !this._map || !this._container) return;
      if (this._autopanning) { this._autopanning = false; return; }
      const map = this._map;
      /* The view is still on its way somewhere (a search flying to its result, a zoom to fit): a bubble is brought
       * into the view the map is going to, not the one it is leaving. Measured now it would be fitted to a place
       * the map is about to leave, and the pan it asked for would fight the move already under way - which is how a
       * search ends up beside its own result. */
      if (map.isMoving()) {
        if (!this._panWaiting) {
          this._panWaiting = true;
          map.once('moveend', () => { this._panWaiting = false; if (this._map) this._adjustPan(); });
        }
        return;
      }
      const marginBottom = parseInt(window.getComputedStyle(this._container).marginBottom, 10) || 0;
      const height = this._container.offsetHeight + marginBottom;
      const width = this._containerWidth;
      map._placeOne(this); // (for the camera as it is now, so that what is read here is where the box really is)
      const shift = map._htmlShift, pos = this._mbPos;
      const at = point(this._containerLeft + pos.x + shift.x, pos.y + shift.y - height - this._containerBottom);
      const pad = point(this.options.autoPanPadding);
      const padTL = point(this.options.autoPanPaddingTopLeft || pad);
      const padBR = point(this.options.autoPanPaddingBottomRight || pad);
      const size = map.getSize();
      let dx = 0, dy = 0;
      if (at.x + width + padBR.x > size.x) dx = at.x + width - size.x + padBR.x;
      if (at.x - dx - padTL.x < 0) dx = at.x - padTL.x;
      if (at.y + height + padBR.y > size.y) dy = at.y + height - size.y + padBR.y;
      if (at.y - dy - padTL.y < 0) dy = at.y - padTL.y;
      if (!dx && !dy) return;
      if (this.options.keepInView) this._autopanning = true;
      map.fire('autopanstart');
      map.panBy([dx, dy]);
    }
  });
  // The preclick that would close a bubble, stopped by the object the bubble belongs to: the mark goes on the copy
  // the preclick pass was made with, never on the click itself.
  function stopPre(e) { if (e.originalEvent) e.originalEvent._stopped = true; }

  /* ---------------------------------------------------------------- opening a tip
   * Hover, the keyboard and a tap open a tip; a hover opening waits until the pointer has rested for as long as the
   * setting says (js/util.js: MB.tooltipDelay), and any movement beyond a few pixels starts the wait again and hides
   * a tip that had opened. Permanent tips (the measurement labels) and openings by click or focus are immediate. */

  const MOVE_TOLERANCE = 4; // px of jitter still counts as resting
  const waiting = new Set();  // objects whose tip is waiting for the pointer to rest
  const openHover = new Set(); // objects whose hover tip is open

  function cancelTip(layer) {
    if (layer._mbTipTimer) { clearTimeout(layer._mbTipTimer); layer._mbTipTimer = null; }
    layer._mbPendingTip = null;
    waiting.delete(layer);
    openHover.delete(layer);
  }

  kit.Layer.include({
    // The whole set the previous library wired, with this kit's delay in the hover half.
    _initTooltipInteractions(remove) {
      if (!remove && this._tooltipHandlersAdded) return;
      const onOff = remove ? 'off' : 'on';
      const events = { remove: this.closeTooltip, move: this._moveTooltip };
      if (this._tooltip.options.permanent) events.add = this._openTooltip;
      else {
        events.mouseover = this._openTooltip;
        events.mouseout = this.closeTooltip;
        events.click = this._openTooltip;
        if (this._map) this._addFocusListeners(); else events.add = this._addFocusListeners;
      }
      if (this._tooltip.options.sticky) events.mousemove = this._moveTooltip;
      this[onOff](events);
      this._tooltipHandlersAdded = !remove;
    },
    _addFocusListeners() {
      if (this.getElement) this._addFocusListenersOnLayer(this);
      else if (this.eachLayer) this.eachLayer(this._addFocusListenersOnLayer, this);
    },
    // Only a keyboard focus opens a tip: a click on an object focuses its element too, and that must not jump the
    // hover delay. A tip unbound since leaves nothing to open (the listener stays on the element).
    _addFocusListenersOnLayer(layer) {
      const el = typeof layer.getElement === 'function' && layer.getElement();
      if (!el) return;
      DomEvent.on(el, 'focus', function () {
        if (!this._tooltip || this._tooltip.options.permanent) return;
        try { if (el.matches && !el.matches(':focus-visible')) return; } catch (e) { /* older engines: open anyway */ }
        this._tooltip._source = layer;
        this.openTooltip();
      }, this);
      DomEvent.on(el, 'blur', function () { if (this._tooltip && !this._tooltip.options.permanent) this.closeTooltip(); }, this);
    },
    _setAriaDescribedByOnLayer(layer) {
      const el = typeof layer.getElement === 'function' && layer.getElement();
      if (el && this._tooltip && this._tooltip._container) el.setAttribute('aria-describedby', this._tooltip._container.id);
    },

    _openTooltip(e) {
      if (!this._tooltip || !this._map) return;
      this._tooltip._source = (e && (e.layer || e.target)) || this;
      const hover = e && (e.type === 'mouseover' || e.type === 'mousemove');
      if (this._tooltip.options.permanent || !hover) { cancelTip(this); this._openTooltipNow(e); return; }
      scheduleTip(this, e);
    },
    _openTooltipNow(e) {
      if (!this._tooltip || !this._map) return;
      this.openTooltip(this._tooltip.options.sticky && e ? e.latlng : undefined);
    },
    _moveTooltip(e) {
      if (this._tooltip && !this._tooltip.options.permanent) {
        const pt = e && e.containerPoint;
        if (this._mbTipTimer) {
          if (!this._mbRestPoint || !pt || pt.distanceTo(this._mbRestPoint) > MOVE_TOLERANCE) scheduleTip(this, e);
          else this._mbPendingTip = e;
          return;
        }
        if (this.isTooltipOpen() && this._mbOpenPoint && pt && pt.distanceTo(this._mbOpenPoint) > MOVE_TOLERANCE) {
          closeTipNow(this);
          scheduleTip(this, e);
          return;
        }
      }
      let latlng = e.latlng;
      if (this._tooltip.options.sticky && e.originalEvent && this._map) {
        latlng = this._map.mouseEventToLatLng(e.originalEvent);
      }
      this._tooltip.setLatLng(latlng);
    },
    closeTooltip() {
      cancelTip(this);
      if (this._tooltip) return this._tooltip.close();
    }
  });

  // The tip's own close, with none of the waiting undone (the wait is being restarted around it).
  function closeTipNow(layer) { if (layer._tooltip) layer._tooltip.close(); }

  function scheduleTip(layer, e) {
    const delay = MB.tooltipDelay ? MB.tooltipDelay() : 0;
    if (layer._mbTipTimer) clearTimeout(layer._mbTipTimer);
    layer._mbPendingTip = e;
    layer._mbRestPoint = e && e.containerPoint ? e.containerPoint : null;
    waiting.add(layer);
    if (delay <= 0) { layer._mbTipTimer = null; waiting.delete(layer); layer._openTooltipNow(e); return; }
    layer._mbTipTimer = setTimeout(() => {
      layer._mbTipTimer = null;
      waiting.delete(layer);
      const ev = layer._mbPendingTip;
      layer._mbPendingTip = null;
      layer._mbLastOpenEvent = ev;
      if (!ev || !layer._tooltip || !layer._map) return;
      layer._openTooltipNow(ev);
      layer._mbOpenPoint = layer._mbRestPoint;
      openHover.add(layer);
    }, delay);
  }

  // A marker gets no mousemove of its own, so the map's is what tells a waiting tip that the pointer has moved on.
  kit.Map.addInitHook(function () {
    this._htmlStart();
    this.on('mousemove', e => {
      waiting.forEach(layer => {
        if (layer._mbRestPoint && e.containerPoint.distanceTo(layer._mbRestPoint) > MOVE_TOLERANCE) {
          scheduleTip(layer, extend({}, layer._mbPendingTip, { containerPoint: e.containerPoint }));
        }
      });
      openHover.forEach(layer => {
        if (layer._mbOpenPoint && e.containerPoint.distanceTo(layer._mbOpenPoint) > MOVE_TOLERANCE) {
          const ev = extend({}, layer._mbLastOpenEvent || {}, { containerPoint: e.containerPoint });
          closeTipNow(layer);
          openHover.delete(layer);
          scheduleTip(layer, ev); // it opens again once the pointer rests; leaving the object cancels that
        }
      });
    });
    this.on('movestart', () => { waiting.forEach(cancelTip); });
    // The pointer really leaving the map gives up every wait. Not any mouseout inside it: the engine passes on the
    // mouseout of every element the pointer crosses, so an icon made of an outline, a drawing and a label would
    // cancel the wait each time the pointer moved from one of its own pieces to the next, and the tip would never
    // open at all.
    this.on('mouseout', e => {
      const out = e && e.originalEvent, container = this.getContainer();
      let el = out && out.relatedTarget;
      if (el) { while (el && el !== container) el = el.parentNode; if (el === container) return; }
      waiting.forEach(cancelTip);
    });
  });

  /* ---------------------------------------------------------------- opening a bubble
   * A click on an object with a bubble opens it, Enter on a focused one does too, and clicking the same object again
   * closes it - which is what the previous library's own handlers did. */

  kit.Layer.include({
    _openPopup(e) {
      if (!this._popup || !this._map) return;
      DomEvent.stopPropagation(e);
      const source = (e && (e.layer || e.target)) || this;
      if (this._popup._source !== source || this._popup._source instanceof kit.FeatureGroup) {
        this._popup._source = source;
        this.openPopup(e.latlng);
      } else if (this._map.hasLayer(this._popup)) this.closePopup();
      else this.openPopup(e.latlng);
    },
    _onKeyPress(e) { if (e.originalEvent && (e.originalEvent.key === 'Enter' || e.originalEvent.keyCode === 13)) this._openPopup(e); }
  });

  const bindPopup = kit.Layer.prototype.bindPopup;
  const unbindPopup = kit.Layer.prototype.unbindPopup;
  kit.Layer.include({
    bindPopup(content, options) {
      const had = this._popupHandlersAdded;
      bindPopup.call(this, content, options);
      if (!had) this.on({ click: this._openPopup, keypress: this._onKeyPress });
      return this;
    },
    unbindPopup() {
      if (this._popup) this.off({ click: this._openPopup, keypress: this._onKeyPress });
      return unbindPopup.call(this);
    }
  });
})(window.MB);
