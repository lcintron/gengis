/* GenGIS - drawing something new: a small state machine per tool over the map's own click, move and double-click,
 * with the preview it draws while the shape is being made.
 *
 * One mode is armed at a time (js/tools.js arms it when the tool changes). A mode holds the places that have been
 * clicked and where the pointer is now; every click and every move goes through the one snap search (js/edit/core.js),
 * so what the next point catches is decided in the same place for drawing as for editing, and read from the setting
 * afresh every time.
 *
 * What is drawn while a shape is being made - the line or the shape through the points placed, the dashed ghost from
 * the last of them to the pointer, a dot on each point and the cursor's own dot - is not part of the project: it goes
 * in a pane of its own above the objects, which takes no pointer events at all, so nothing of it can be clicked,
 * caught or picked.
 *
 * Finishing hands the object to MB.tools.created, which is where it joins the project, takes its color and its one
 * undo step, and the tool either stays in hand or hands back to Select.
 *
 * A rectangle is a rectangle on the ground, so its corners are worked out in the map's own projection (world pixels
 * at this zoom) and never in pixels of the screen; the two-point modes hand over the places themselves, so a corner
 * that caught something is that catch, to the number.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const edit = MB.edit = MB.edit || {};

  const PANE = 'mb-draw';
  // How near a point already placed a click counts as being on it: the dot that marks it is about this wide, and a
  // finger covers more than a pointer does (the same allowance the hit test makes, js/mapkit/draw.js). A click there
  // is the point's, never a new one beside it - which is also what makes the second click of a double-click, two or
  // three pixels off, add nothing.
  const VERTEX_PX = 7, TOUCH_PX = 13;
  const vertexReach = () => (window.matchMedia && window.matchMedia('(pointer: coarse)').matches ? TOUCH_PX : VERTEX_PX);
  const SLOP_PX = 3;     // a press that travels no further than this is a click and not a drag (js/edit/core.js)
  const MIN_RECT_PX = 2; // a rectangle narrower than this across is a stray click, not a shape

  // The modes. `least` is the fewest points a line or a shape can be finished with and `closes` says a click back on
  // the first point closes it; `rect` and `circle` are the two that draw a shape of their own; `point` is one click
  // and done.
  const MODES = {
    marker: { point: true },
    text: { point: true, noSnap: true },
    line: { least: 2, closes: true },
    polygon: { least: 3, closes: true },
    rectangle: { rect: true },
    circle: { circle: true }
  };

  // The preview, all of it in the pane above and none of it a pointer target.
  let line = null, ghost = null, shape = null, dots = [], cursorDot = null;

  /* The map's own double-click zoom, owed back.
   * A tool that is finished by a double-click takes that zoom off the map while it is in hand, and the shape it
   * makes can put the tool away on the spot ("Keep drawing tool active" off) - from inside the click that finished
   * it. Giving the zoom back there and then hands the rest of that same double-click to the engine, which zooms on
   * the press the user drew with. So it is given back once that press is over: at the next press, or after the
   * moment a double-click can span, whichever comes first. Every other way out gives it back at once. */
  const DOUBLE_MS = 400;
  let inEvent = false, owed = null, giveBack = null;
  function zoomBackLater() {
    if (owed) return; // already owed: what is waiting will give it back
    giveBack = () => {
      clearTimeout(owed);
      owed = null;
      window.removeEventListener('pointerdown', giveBack, true);
      giveBack = null;
      // (not while a tool that wants it off is in hand again: that one took it for itself)
      if (!draw.mode || !MODES[draw.mode].least) MB.map.doubleClickZoom.enable();
    };
    owed = setTimeout(giveBack, DOUBLE_MS);
    window.addEventListener('pointerdown', giveBack, true);
  }

  // Whether a press of the map's was made with the first button, or with a finger or a pen, which say the same.
  const firstButton = e => !(e.originalEvent && e.originalEvent.button);

  const style = () => MB.tools.drawOptions();
  // Nothing of the preview takes a pointer, and none of it belongs to the project (so nothing searches it either:
  // what can be caught is what the project holds, js/edit/core.js).
  const preview = o => Object.assign({ pane: PANE, interactive: false }, o);
  // The map's own projection, which is the frame a rectangle's corners are worked out in.
  const px = ll => MB.map.project(ll, MB.map.getZoom());
  const unpx = p => MB.map.unproject(MB.kit.point(p.x, p.y), MB.map.getZoom());
  const rectMode = () => (MB.rectDraw && MB.rectDraw.mode) || 'corner';

  // The corners the rectangle modes make of the points placed and the point the pointer is at, or null while there
  // is not enough to make one of: two opposite corners (Diagonal), a center and a corner, or two points for one side
  // and a third for the depth.
  function rectRing(pts, to) {
    if (!pts.length || !to) return null;
    const mode = rectMode();
    if (mode === 'corner') {
      // the two places themselves, so a corner that caught something keeps that catch's own numbers
      const b = MB.kit.latLngBounds(pts[0], to);
      return [b.getSouthWest(), b.getNorthWest(), b.getNorthEast(), b.getSouthEast()];
    }
    if (mode === 'center') return MB.rectFromCenter(px(pts[0]), px(to)).map(unpx);
    if (pts.length < 2) return null; // three points: the side itself is still being drawn
    const ring = MB.rectFrom3(px(pts[0]), px(pts[1]), px(to));
    return ring ? ring.map(unpx) : null;
  }
  // Whether that ring is a rectangle somebody meant to draw. The two modes that work the corners out themselves
  // refuse one too thin to be meant; the diagonal mode draws the box of the two places it was given, whatever it is
  // (a click back on the first corner is refused before this, where it is read as that corner's own click).
  function bigEnough(ring) {
    if (!ring || ring.length !== 4) return false;
    if (rectMode() === 'corner') return true;
    const p = ring.map(px), side = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
    return side(p[0], p[1]) >= MIN_RECT_PX && side(p[0], p[3]) >= MIN_RECT_PX;
  }

  const draw = edit.draw = {
    mode: null,    // the mode armed, by its tool's name, or null
    pts: [],       // the places placed so far
    cursor: null,  // where the next point would land: what the pointer caught, or the pointer's own place
    pressed: null, // where a press began, while it lasts (the Shift press below)
    pending: null, // a press whose click the engine swallowed, still to be taken as one (onUp below)
    clicks: 0,     // how many clicks this tool has taken, which is how a click that never came is told

    init() {
      const pane = MB.map.createPane(PANE);
      pane.style.zIndex = 450; // over the objects (400), under the markers (600)
      pane.style.pointerEvents = 'none';
      this._click = e => this.onClick(e);
      this._move = e => this.onMove(e);
      this._dbl = e => this.onDouble(e);
      this._down = e => this.onDown(e);
      this._up = e => this.onUp(e);
    },

    armed() { return !!this.mode; },
    // Whether the map is still owed its double-click zoom back (above). js/tools.js asks before it changes tools:
    // whatever comes next takes the debt over, and a tool that wants that zoom off takes it off for itself.
    zoomOwed() { return !!owed; },
    payZoomDebt() { if (giveBack) giveBack(); },
    // The map's own double-click zoom, given back by whatever took it off. Inside the press being dealt with it is
    // owed rather than given: the double-click that finished a shape or a measurement is the very press the engine
    // would zoom with (js/tools.js, the measuring tools).
    giveZoomBack(insidePress) {
      if (insidePress) zoomBackLater();
      else MB.map.doubleClickZoom.enable();
    },
    // What is being drawn, for whatever follows it along (the radius label, a finger's drag).
    state() { return { shape: this.mode, pts: this.pts.slice(), cursor: this.cursor }; },

    // Arm a mode. Whatever was armed goes first; a name this build has no mode for arms nothing at all.
    start(name) {
      this.stop();
      if (!MODES[name]) return false;
      this.mode = name;
      this.pts = [];
      this.cursor = null;
      // A double-click is how a line and a shape are finished, so the map does not zoom on one while that tool is in
      // hand. Nothing else here is finished by a double-click, and those tools leave the zoom alone, as they did.
      if (MODES[name].least) MB.map.doubleClickZoom.disable();
      MB.map.on('click', this._click);
      MB.map.on('mousemove', this._move);
      MB.map.on('dblclick', this._dbl);
      MB.map.on('mousedown', this._down);
      MB.map.on('mouseup', this._up);
      build(name);
      MB.emit('drawstart', this.state());
      return true;
    },

    // The tool is going: the mode, the preview and whatever it had caught.
    stop() {
      if (!this.mode) return;
      this.pending = null; // a press still waiting for its click goes with the drawing it would have added to
      const wasFinishedByDouble = !!MODES[this.mode].least;
      this.mode = null;
      this.pts = [];
      this.cursor = null;
      this.pressed = null;
      MB.map.off('click', this._click);
      MB.map.off('mousemove', this._move);
      MB.map.off('dblclick', this._dbl);
      MB.map.off('mousedown', this._down);
      MB.map.off('mouseup', this._up);
      // the map's own zoom back, when the press that put the tool away is over (above)
      if (wasFinishedByDouble) {
        if (inEvent) zoomBackLater();
        else MB.map.doubleClickZoom.enable();
      }
      clear();
      MB.snap.hide();
      MB.emit('drawend');
    },

    // The points go, the tool stays in hand (a shape finished, or one given up on).
    cancel() {
      if (!this.mode) return;
      this.pending = null;
      this.pts = [];
      this.cursor = null;
      this.redraw();
      MB.snap.hide();
    },

    // The style the next object will have, on the preview (the palette moved on, the defaults changed).
    restyle() {
      if (!this.mode) return;
      const o = style();
      if (line) line.setStyle(Object.assign({}, o.templineStyle, { fill: false }));
      if (ghost) ghost.setStyle(Object.assign({}, o.hintlineStyle, { fill: false }));
      if (shape) shape.setStyle(Object.assign({}, o.pathOptions));
      dots.forEach(d => { if (d.setStyle) d.setStyle({ color: o.pathOptions.color }); }); // (a rectangle's start marker has none)
    },

    // The preview where the state says it is now.
    redraw() {
      if (!this.mode) return;
      const m = MODES[this.mode], pts = this.pts, o = style();
      // a line or a shape: the points placed, and the dashed ghost from the last of them to the pointer. A
      // three-point rectangle draws its side the same way until the side is down.
      const drawn = m.least ? pts : (m.rect && rectMode() === 'three' && pts.length < 2 ? pts : []);
      const ghosted = drawn.length && this.cursor ? [drawn[drawn.length - 1], this.cursor] : [];
      if (line) line.setLatLngs(drawn.length > 1 ? drawn : []);
      if (ghost) ghost.setLatLngs(ghosted);
      // the shape itself, while it is dragged out
      if (m.rect) onMap(shape, rectRing(pts, this.cursor), ring => shape.setLatLngs(ring));
      if (m.circle) onMap(shape, pts.length ? this.radius() : 0, r => { shape.setLatLng(pts[0]); shape.setRadius(r); });
      // a dot on each point placed, the first of a rectangle being the one the center mode draws as an X
      while (dots.length > pts.length) MB.map.removeLayer(dots.pop());
      pts.forEach((ll, i) => {
        if (dots[i]) { dots[i].setLatLng(ll); return; }
        // a white disc with the object's own color round it, the size these dots have always been (and the size of
        // the reach a click on one is allowed, above)
        dots[i] = (m.rect && i === 0 ? startMarker(ll)
          : MB.kit.circleMarker(ll, preview({ radius: 6, color: o.pathOptions.color, weight: 2, opacity: 1, fill: true, fillColor: '#ffffff', fillOpacity: 1 }))).addTo(MB.map);
      });
      if (!this.cursor) return;
      // The dot under the pointer is made on the first move and not before: a tool armed while the pointer is away
      // from the map leaves nothing on it.
      if (!cursorDot) {
        cursorDot = MB.kit.marker(this.cursor, preview({
          icon: MB.kit.divIcon({ className: 'mb-draw-cursor', iconSize: [12, 12], iconAnchor: [6, 6], html: '' }), keyboard: false
        })).addTo(MB.map);
      } else cursorDot.setLatLng(this.cursor);
    },
    refresh() { this.redraw(); },

    // How wide the circle in hand is: the radius typed into the label on the map, or the one being dragged out.
    radius() {
      if (!this.pts.length) return 0;
      const typed = MB.circleRadius && MB.circleRadius.locked;
      return typed || (this.cursor ? this.pts[0].distanceTo(this.cursor) : 0);
    },

    /* ---------------------------------------------------------------- the map's own events */

    // What the pointer is over: the catch there, or the place itself. The first point of a line or a shape with three
    // of them is a target of its own - the magnet that closes it - and it is searched whatever the setting says, as
    // it always was. A text catches nothing: it is placed where the pointer is.
    track(e) {
      const m = MODES[this.mode], oe = e.originalEvent;
      let r;
      if (m.noSnap) {
        MB.snap.hide();
        r = { latlng: MB.map.fromScreen(e.containerPoint), hit: null };
      } else {
        const extra = m.closes && this.pts.length >= 3 ? [{ latlng: this.pts[0], kind: 'close' }] : [];
        r = MB.edit.snap.track(e.containerPoint, { extra, alt: !!(oe && oe.altKey) });
      }
      this.cursor = r.latlng;
      this.redraw();
      MB.emit('drawmove', this.state());
      return r;
    },

    onMove(e) { if (this.mode) this.track(e); },

    onClick(e) {
      if (!this.mode) return;
      this.pending = null; // the click this press owed has come after all
      if (!MB.tools.placingClick(e)) return; // Ctrl or Meta held: the map's own press, which turns the camera
      if (MB.tools.afterDrag) return;        // the click a drag leaves behind is nobody's
      inEvent = true; // this click may be half of a double-click (the zoom owed back, above)
      try { this.click(e); } finally { inEvent = false; }
    },

    click(e) {
      this.clicks++;
      const m = MODES[this.mode], r = this.track(e);
      if (m.point) { this.place(r.latlng); return; }
      if (m.circle) {
        // the center, and then the edge - unless a radius was typed, which makes that first click the whole circle
        if (this.pts.length) { this.finish(false); return; }
        this.pts.push(r.latlng);
        this.redraw();
        if (MB.circleRadius && MB.circleRadius.locked) this.finish(false);
        return;
      }
      if (m.rect) {
        // a click back on a point already placed is that point's: no corner of a rectangle is made there
        if (this.pts.length && this.pointAt(r.latlng) >= 0) return;
        if (this.pts.length >= (rectMode() === 'three' ? 2 : 1)) { this.finish(false); return; }
        this.pts.push(r.latlng);
        this.redraw();
        return;
      }
      // Back on the first point: the outline closes (a line becomes a polygon, in MB.tools.created). The place the
      // click lands on is the caught one, so what is tested here is where the point would really go - the magnet is
      // asked first, and the points already placed after it.
      if (r.hit && r.hit.kind === 'close' && this.pts.length >= 3) { this.finish(true); return; }
      // A click on a point already placed is that point's, never a new one beside it: on a line it finishes there
      // (which is what every vertex marker did), and on a shape it is the first point that closes it and any other
      // that is simply swallowed.
      const on = this.pointAt(r.latlng);
      if (on >= 0) {
        if (this.mode === 'line') this.finish(on === 0 && this.pts.length >= 3);
        else if (on === 0 && this.pts.length >= 3) this.finish(true);
        return;
      }
      this.pts.push(r.latlng);
      this.redraw();
    },

    // Which point already placed a click at this place is on (-1: none). The dot that marks a point is about as
    // wide as the reach allowed here, so what looks like a click on it is one.
    pointAt(ll) {
      const p = MB.map.toScreen(ll), reach = vertexReach();
      for (let i = 0; i < this.pts.length; i++) {
        if (MB.map.toScreen(this.pts[i]).distanceTo(p) <= reach) return i;
      }
      return -1;
    },

    onDouble(e) {
      if (!this.mode || !MODES[this.mode].least) return;
      this.takePending(); // its first half may still owe a click: that point comes before the shape is finished
      // The engine's own handler for this double-click runs after this one, so the zoom is not given back inside it
      // either (stop() above).
      inEvent = true;
      try { this.finish(false); } finally { inEvent = false; }
    },

    /* Shift and a press arms the engine's box zoom, and the engine then swallows the click that ends it however
     * short the press was - so Shift and a click, which is how a point was always placed with the selection kept,
     * would never arrive. The press itself is left alone, so Shift and a drag still zooms to a box; what happens
     * here is that a press which went nowhere, and whose click never came, is taken as that click.
     * The first button's press, that is: the others place nothing, with Shift or without (a finger and a pen come
     * here as the first button). */
    onDown(e) { if (this.mode && firstButton(e)) this.pressed = e.containerPoint; },
    onUp(e) {
      if (!firstButton(e)) return;
      const from = this.pressed;
      this.pressed = null;
      const oe = e.originalEvent;
      if (!this.mode || !from || !oe || !oe.shiftKey) return;
      if (from.distanceTo(e.containerPoint) > SLOP_PX) return; // it travelled: a box zoom, not a click
      // A press on something the map draws as HTML - a pin, a text - is that object's, and the map would never have
      // heard its click either (js/mapkit/html.js): nothing is owed for it.
      const t = oe.target;
      if (t && t.closest && t.closest('.mb-marker-pane')) return;
      this.takePending(); // a press before this one that is still owed goes first, in the order they were made
      this.pending = { e, clicks: this.clicks };
      setTimeout(() => this.takePending(), 0);
    },

    // The click a swallowed press owes, taken now. It is taken before anything else can happen to the drawing -
    // the double-click that press is the first half of, a tool put away, a shape finished - because the point
    // belongs before those and not after them.
    takePending() {
      const p = this.pending;
      this.pending = null;
      if (p && this.mode && this.clicks === p.clicks) this.onClick(p.e);
    },

    /* ---------------------------------------------------------------- what it makes */

    // The modes that are one click: a marker, and a text (whose box is written in by js/edit/text.js).
    place(ll) {
      if (this.mode === 'text') {
        if (MB.tools.textWaits) return; // its layer is hidden, so its box could never be typed in (js/tools.js)
        const layer = MB.kit.marker(ll, { textMarker: true, text: '' });
        MB.tools.created('text', layer);
        // the box takes the keyboard the moment it is there, so what is typed next goes into the text just placed
        if (layer.textBox && layer.textBox.enable) layer.textBox.enable();
        if (layer.textBox && layer.textBox.focus) layer.textBox.focus();
        return;
      }
      MB.tools.created('marker', MB.kit.marker(ll, { icon: style().markerStyle.icon }));
    },

    // The shape in hand, done. Whether one was really made (too little of it: nothing, and the tool stays as it was).
    finish(closed) {
      const m = MODES[this.mode];
      if (!m || m.point) return false;
      const o = style().pathOptions;
      if (m.circle) {
        const r = this.radius();
        if (!this.pts.length || !(r > 0)) return false;
        const center = this.pts[0];
        this.pts = [];
        this.redraw();
        MB.snap.hide();
        MB.tools.created('circle', MB.kit.circle(center, Object.assign({ radius: r }, o)));
        return true;
      }
      if (m.rect) {
        const ring = rectRing(this.pts, this.cursor);
        if (!bigEnough(ring)) return false;
        this.pts = [];
        this.redraw();
        MB.snap.hide();
        const layer = MB.kit.rectangle(MB.kit.latLngBounds(ring), Object.assign({}, o));
        // A turned rectangle is kept corner by corner, in the order it was made: its box would straighten it. An
        // upright one is its box, in the order every rectangle of a project is written in - which is what it is
        // given back as when the project is opened again (js/features.js, MB.restoreFeature).
        if (MB.rectRing(ring)) layer.setLatLngs(ring);
        MB.tools.created('rectangle', layer);
        return true;
      }
      const pts = this.pts.slice();
      // A line whose last point came to rest on its own first one is a closed outline too (the magnet pulls the
      // pointer in even with snapping off, so this is what the user saw happen).
      if (!closed && m.closes && pts.length >= 4 && MB.pxDist(pts[0], pts[pts.length - 1]) <= MB.SNAP_PX) {
        pts.pop();
        closed = true;
      }
      if (pts.length < (closed ? 3 : m.least)) return false;
      const type = this.mode;
      const layer = type === 'polygon' ? MB.kit.polygon(pts, Object.assign({}, o))
        : MB.kit.polyline(pts, Object.assign({}, o, { fill: false }));
      this.pts = [];
      this.redraw();
      MB.snap.hide(); // the catch it was finished on is announced afresh on the next move
      MB.tools.created(type, layer, { closed: !!closed });
      return true;
    }
  };

  /* ---------------------------------------------------------------- the preview objects */

  // The first point of a rectangle: the dot the center mode draws as an X, because that point is the middle of the
  // rectangle and not a corner of it (css/app.css, .mb-rect-center .rect-start-marker).
  function startMarker(ll) {
    return MB.kit.marker(ll, preview({
      icon: MB.kit.divIcon({ className: 'mb-draw-cursor rect-start-marker visible', iconSize: [14, 14], iconAnchor: [7, 7], html: '' }),
      keyboard: false
    }));
  }

  // A preview that is only on the map while there is something to show.
  function onMap(layer, has, place) {
    if (!layer) return;
    if (!has) { if (MB.map.hasLayer(layer)) MB.map.removeLayer(layer); return; }
    place(has);
    if (!MB.map.hasLayer(layer)) layer.addTo(MB.map);
  }

  function build(name) {
    const o = style(), m = MODES[name];
    if (m.point) return; // one click: there is nothing to preview but the cursor
    if (m.circle) {
      // off the map until there is a center to draw it around (where it would be is nowhere in particular)
      shape = MB.kit.circle(MB.map.getCenter(), preview(Object.assign({ radius: 0 }, o.pathOptions)));
      return;
    }
    if (m.rect) shape = MB.kit.polygon([], preview(Object.assign({}, o.pathOptions)));
    else line = MB.kit.polyline([], preview(Object.assign({}, o.templineStyle, { fill: false }))).addTo(MB.map);
    ghost = MB.kit.polyline([], preview(Object.assign({}, o.hintlineStyle, { fill: false }))).addTo(MB.map);
  }

  function clear() {
    [line, ghost, shape, cursorDot].concat(dots).forEach(l => { if (l && MB.map.hasLayer(l)) MB.map.removeLayer(l); });
    line = ghost = shape = cursorDot = null;
    dots = [];
  }
})(window.MB);
