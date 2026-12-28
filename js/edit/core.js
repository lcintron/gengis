/* GenGIS - what every edit by hand is made of: who may start one, the one drag the editor and the drawing tools both
 * use, and what a point on screen catches.
 *
 * Three things live here because handles (js/edit/handles.js), the whole-object drag (js/scaletool.js), the ground
 * image's handle (js/features.js) and the drawing tools (js/edit/draw.js) would otherwise each have their own copy:
 *
 *   - MB.edit.canStart(e): the "Ctrl or the right button never starts an edit" rule, in one place. A press it
 *     refuses is left entirely alone - not prevented, not stopped - so it reaches the map engine, which turns the
 *     camera with Ctrl and the right button and pans with a plain one.
 *   - MB.edit.gesture(e, h): one press followed to its end. The pointer is captured, the map's own handlers are
 *     switched off for as long as it lasts, and it ends exactly once: dropped (end), or given up (cancel) by Escape,
 *     a lost pointer, a second finger, a window that lost the keyboard, a zoom, or an undo. A gesture that is given
 *     up puts nothing back itself - the handler holds the snapshot and decides.
 *   - MB.edit.snap: what a pixel catches, read from MB.state.snapping every time (nothing is remembered between
 *     searches, so a setting changed, an undo, or an object taken away can never leave a stale catch behind).
 *
 * Everything here works in container pixels, unrounded, through MB.map.toScreen / fromScreen and nothing else.
 *
 * The nearest point of a segment is adapted from Leaflet 1.9.4 (BSD 2-Clause: js/mapkit/LICENSE-leaflet), and
 * the rule that an end wins over the edge from Leaflet-Geoman 2.20.2 (MIT: js/mapkit/LICENSE-geoman).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const edit = MB.edit = MB.edit || {};

  // The map's own pointer and keyboard handlers, off while a gesture runs: a drag works in the pixels of the frame it
  // started in, and the map must not pan, zoom or scroll out from under it (js/scaletool.js did the same by hand).
  const HANDLERS = ['dragging', 'touchZoom', 'boxZoom', 'doubleClickZoom', 'scrollWheelZoom', 'keyboard'];

  // The one gesture that can be running. A second press while it runs is refused rather than queued.
  let live = null;

  // Where the pointer is, in the map's own pixels, unrounded.
  const at = e => MB.map.mouseEventToContainerPoint(e);

  edit.canStart = function (e) {
    return !!e && e.button === 0 && !e.ctrlKey && !e.metaKey && e.isPrimary !== false;
  };
  edit.busy = function () { return !!live; };
  // The gesture that is running, given up. A tool change does this before the new tool touches the map's own
  // handlers (js/tools.js): the gesture hands back the ones it switched off, and the new tool then sets its own.
  edit.cancel = function (why) { if (live && live.give) live.give(why || 'tool'); };

  /* opts of the handler h:
   *   slop      how far the pointer must travel before this is a drag and not a click (3 px by default)
   *   start(p, e)  called once, when the pointer first leaves the slop
   *   move(p, e)   every move after that
   *   end(p, e)    the pointer was let go after it had started
   *   cancel(why)  'escape' | 'lost' | 'zoom' | 'tool' | 'history' - it was given up after it had started
   *   keepClicks   the caller keeps the press from the engine itself (see below)
   *   holds()      the objects of the project this gesture is moving (see rebuilt below)
   * p is a container point, unrounded. A press that never leaves the slop calls nothing at all: it was a click, and
   * it stays the click of whatever was pressed. */
  edit.gesture = function (e, h) {
    if (!edit.canStart(e) || live) return false;
    h = h || {};
    // A commit waiting to be saved (a color picked a moment ago, a text just typed in) is saved before this gesture
    // begins, so that what it did and what this drag does are two steps and not one.
    if (MB.flushEdits) MB.flushEdits();
    // The engine pans and zooms from mousedown, touchstart and dblclick rather than from the pointer events, and
    // preventing the press is what keeps the browser from sending any of those at all. A caller that holds those off
    // itself (js/edit/handles.js stops mousedown and touchstart on the handle) says so here, and then the click and
    // the double-click the browser forms are left alone - a double-click on a handle still zooms the map, as it did.
    if (!h.keepClicks) e.preventDefault();
    e.stopPropagation();
    const target = e.target;
    try { if (target && target.setPointerCapture) target.setPointerCapture(e.pointerId); }
    catch (err) { /* the pointer is gone already: the window listeners below still follow it */ }

    const off = HANDLERS.filter(k => MB.map[k] && MB.map[k].enabled());
    off.forEach(k => MB.map[k].disable());

    if (MB.map.holdGround) MB.map.holdGround(true, 'edit'); // (no heights arrive under what is being moved)
    const g = live = { h, pointer: e.pointerId, from: at(e), last: at(e), started: false, off, target };
    const slop = g.h.slop == null ? 3 : g.h.slop;
    const call = (name, a, b) => { const fn = g.h[name]; if (typeof fn === 'function') fn(a, b); };

    const onMove = ev => {
      if (ev.pointerId !== g.pointer) return;
      const p = g.last = at(ev);
      if (!g.started) {
        if (Math.abs(p.x - g.from.x) + Math.abs(p.y - g.from.y) < slop) return;
        g.started = true;
        call('start', p, ev);
      }
      call('move', p, ev);
    };
    const onUp = ev => {
      if (ev.pointerId !== g.pointer) return;
      const p = at(ev), started = g.started;
      stop();
      if (!started) return; // it never left the slop: a click, and nobody's gesture
      call('end', p, ev);
      // The browser sends the click a drag leaves behind to whatever is under the pointer now, which is rarely what
      // the drag began on: read as a click it would drop the selection or pick up something else. js/tools.js lets
      // that one by, and the press below clears the mark so the next real click counts.
      if (MB.tools) MB.tools.afterDrag = true;
    };
    const onCancel = ev => { if (ev.pointerId === g.pointer) give('lost'); };
    // A second finger on the map is a pinch, not an edit (js/tools.js reads a second pointer the same way).
    const onOther = ev => { if (ev.pointerId !== g.pointer) give('lost'); };
    const onBlur = () => give('lost');
    const onKey = ev => {
      if (ev.key !== 'Escape') return;
      // stopped as well as prevented: js/ui.js drops the selection on Escape, and the gesture was given up, not the
      // object the user is still working with
      ev.preventDefault();
      ev.stopPropagation();
      give('escape');
    };
    const onZoom = () => give('zoom');
    // A step in the history is not by itself the end of a drag: anything at all can save one while the pointer is
    // down (a commit that was waiting, and the end of this gesture itself). What ends it is the objects it is moving
    // having been built afresh under it - an undo, a redo, a project opened, a delete - because what it holds is
    // then not what is on the map any more.
    const onHistory = () => {
      const held = typeof g.h.holds === 'function' ? g.h.holds() : g.h.holds;
      // a gesture that names nothing it holds ends on any step, which is the safe side of not knowing
      if (!held || !held.length || held.some(l => !l || !l.mb || MB.featureLayers[l.mb.id] !== l)) give('history');
    };

    function stop() {
      if (live !== g) return;
      live = null;
      if (MB.map.holdGround) MB.map.holdGround(false, 'edit');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('pointerdown', onOther, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey, true);
      MB.map.off('zoomstart', onZoom);
      MB.off('history', onHistory);
      try { if (g.target && g.target.releasePointerCapture) g.target.releasePointerCapture(g.pointer); }
      catch (err) { /* already released with the pointer */ }
      g.off.forEach(k => MB.map[k].enable());
    }
    // Given up: the handlers are off and the snapshot is put back by whoever holds it. 'history' is the one case
    // where nothing may be put back - an undo or a redo built the objects afresh, and the snapshot is of objects
    // that are no longer on the map.
    function give(why) {
      const started = g.started;
      stop();
      if (started) call('cancel', why);
    }
    g.give = give;

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('pointerdown', onOther, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey, true);
    MB.map.on('zoomstart', onZoom);
    MB.on('history', onHistory);
    return true;
  };

  // A press begins afresh: nothing is owed to the drag before it. The map's own mousedown used to say this
  // (js/tools.js), and it no longer arrives for a press a gesture swallowed.
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pointerdown', () => { if (MB.tools) MB.tools.afterDrag = false; }, true);
  }

  /* ---------------------------------------------------------------- what a pixel catches
   * The rules every project on disk was drawn with:
   *   - a marker, a text and a circle are one point each (a circle by its center, never by its edge);
   *   - a line or a ring is caught at the nearest point of its nearest segment, and when that point is within the
   *     tolerance of one of that segment's ends, the end wins;
   *   - a picture is never a target;
   *   - Alt held suspends snapping.
   * The search reads the setting every time and keeps nothing: there is no list to go stale and no memory of the
   * last catch to be caught again in silence. */

  const KIND_POINT = 'point', KIND_VERTEX = 'vertex', KIND_END = 'endpoint', KIND_EDGE = 'edge';
  // Objects that are one point: what they are caught by is where they sit. (A circle is caught by its center too,
  // but not only: see below.)
  const POINTS = ['marker', 'text'];
  // Objects whose points are an open line, so its first and last are line ends and not plain vertices.
  const OPEN = ['line', 'measure-line', 'ink'];
  // How many points a circle's edge is searched as, which is how many it is drawn with (js/mapkit/draw.js).
  const CIRCLE_POINTS = 128;

  // Every ring and part of an object, each as a flat array of its places.
  function partsOf(layer) {
    const out = [];
    const walk = list => {
      if (!list || !list.length) return;
      if (MB.isLatLng(list[0])) out.push(list);
      else list.forEach(walk);
    };
    if (layer.getLatLngs) walk(layer.getLatLngs());
    // A circle has no points of its own: it is searched as the ring it is drawn as, so its edge catches and
    // not only its center.
    else if (layer.getRadius && layer.getLatLng) out.push(circleRing(layer.getLatLng(), layer.getRadius()));
    return out;
  }
  function circleRing(center, mRadius) {
    const s = MB.kit.circleShape(center, mRadius), ring = [];
    for (let i = 0; i < CIRCLE_POINTS; i++) {
      const a = (i / CIRCLE_POINTS) * 2 * Math.PI;
      ring.push(MB.kit.unproject(MB.kit.point(s.center.x + s.rx * Math.cos(a), s.center.y + s.ry * Math.sin(a)), s.zoom));
    }
    return ring;
  }
  // Whether the pointer is near enough a circle's edge for its ring to be worth building at all. The ring is an
  // ellipse that far out (it is drawn as one, which is what high latitudes make of a circle on the ground), so
  // anything nearer the center than its shorter radius, or further out than its longer one, is out of reach of
  // every point of it. Without this, a move over a project of thousands of circles builds a ring of 128 points for
  // each of them, which is the whole cost of the search. It is measured on the ground (groundReach below): the
  // radii are the ground's own pixels, and on a tilted map a circle is drawn nowhere near that wide.
  function edgeInReach(center, mRadius, on) {
    const s = MB.kit.circleShape(center, mRadius);
    const k = MB.kit.scale(MB.map.getZoom()) / MB.kit.scale(s.zoom); // its pixels at that zoom, in the pixels of this one
    const d = (on.tilted ? MB.map.toPlane(center) : MB.map.toScreen(center)).distanceTo(on.p);
    return d >= Math.min(s.rx, s.ry) * k - on.tol && d <= Math.max(s.rx, s.ry) * k + on.tol;
  }
  // The pointer and its reach on the plane of the ground (js/mapkit/map.js, planeOf), once per search. Flat, that is
  // the screen itself. Tilted, a pixel far up the screen is more ground than one near the bottom, so the reach is
  // that of the farthest corner of the square around the pointer: never less than what the screen allows.
  function groundReach(p, tol) {
    if (!MB.map.getPitch()) return { p, tol, tilted: false };
    const q = MB.map.planeOf(p);
    const corners = [[-tol, -tol], [tol, -tol], [tol, tol], [-tol, tol]];
    const far = Math.max(...corners.map(([x, y]) => MB.map.planeOf(p.add(MB.kit.point(x, y))).distanceTo(q)));
    return { p: q, tol: far, tilted: true };
  }
  // The point of the segment a-b nearest p, and how far that is.
  function footOn(p, a, b) {
    let x = a.x, y = a.y;
    const dx = b.x - x, dy = b.y - y, dot = dx * dx + dy * dy;
    if (dot > 0) {
      const t = ((p.x - x) * dx + (p.y - y) * dy) / dot;
      if (t > 1) { x = b.x; y = b.y; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    return MB.kit.point(x, y);
  }
  const copyLL = ll => MB.kit.latLng(ll.lat, ll.lng);

  // The nearest catch this one object offers, or null. dist is how far the pointer is from the object's own line,
  // which is what decides between two objects; the place that comes back can be a vertex a little further off (the
  // priority rule above), and it is then the object's own numbers, with no projection round trip. on: the pointer
  // and its reach on the ground (groundReach above).
  function catchOn(layer, p, tol, on) {
    const t = layer.mb && layer.mb.type;
    const atPoint = ll => ({ latlng: copyLL(ll), layer, kind: KIND_POINT, dist: MB.map.toScreen(ll).distanceTo(p) });
    if (POINTS.indexOf(t) !== -1 && layer.getLatLng) return atPoint(layer.getLatLng());
    const open = OPEN.indexOf(t) !== -1;
    let best = null;
    if (t === 'circle') {
      // a circle's center is one of its catches, and its edge the other - but only a circle whose edge is in reach
      // is searched as a ring at all (edgeInReach above)
      if (!layer.getLatLng || !layer.getRadius) return null;
      best = atPoint(layer.getLatLng());
      if (!edgeInReach(layer.getLatLng(), layer.getRadius(), on)) return best;
    }
    // Where the ground stands up a side is straight on the plane of the map and not on the screen: its nearest place is
    // looked for there, and how far off that is, on the screen again.
    const standing = !!(MB.map.hasTerrain && MB.map.hasTerrain());
    const near = (a, b) => {
      const f = footOn(on.p, a, b);
      if (f.distanceTo(on.p) > on.tol) return null;
      const latlng = MB.map.fromPlane(f);
      return { latlng, at: MB.map.toScreen(latlng) };
    };
    for (const part of partsOf(layer)) {
      const px = part.map(ll => (standing ? MB.map.toPlane(ll) : MB.map.toScreen(ll)));
      const last = part.length - 1;
      // a ring is closed: the segment from its last point back to its first is an edge like any other
      const segs = open ? last : part.length;
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % part.length;
        const met = standing ? near(px[i], px[j]) : null;
        if (standing && !met) continue;
        const f = met ? met.at : footOn(p, px[i], px[j]);
        const d = f.distanceTo(p);
        if (best && d >= best.dist) continue;
        const ends = met ? [part[i], part[j]].map(ll => MB.map.toScreen(ll)) : [px[i], px[j]];
        const da = f.distanceTo(ends[0]), db = f.distanceTo(ends[1]);
        let latlng = null, kind = KIND_EDGE;
        if (Math.min(da, db) < tol) {           // near one end of that segment: the end is the catch
          const k = da <= db ? i : j;
          latlng = copyLL(part[k]);
          kind = open && (k === 0 || k === last) ? KIND_END : KIND_VERTEX;
        } else latlng = met ? met.latlng : MB.map.fromScreen(f);
        best = { latlng, layer, kind, dist: d };
      }
    }
    return best;
  }

  edit.snap = {
    // The catch the last search found (null: none). Taken away wherever the indicator goes (js/geometry.js).
    last: null,

    /* The nearest catch to the pixel p, or null.
     *   exclude    objects the search skips (what is being dragged)
     *   extra      [{ latlng, kind, layer }] searched whatever the setting says: the magnet that closes a shape
     *   tolerance  px (MB.SNAP_PX by default)
     *   alt        the Alt key: snapping is suspended while it is held */
    find(p, opts) {
      opts = opts || {};
      p = MB.kit.point(p);
      const tol = opts.tolerance == null ? MB.SNAP_PX : opts.tolerance;
      let best = null;
      const take = c => { if (c && c.dist <= tol && (!best || c.dist < best.dist)) best = c; };
      for (const x of opts.extra || []) {
        if (!x || !x.latlng) continue;
        take({ latlng: copyLL(x.latlng), layer: x.layer || null, kind: x.kind || KIND_VERTEX,
          dist: MB.map.toScreen(x.latlng).distanceTo(p) });
      }
      if (!MB.state.snapping || opts.alt) return best;
      const exclude = opts.exclude || [], on = groundReach(p, tol);
      for (const id of Object.keys(MB.featureLayers)) {
        const l = MB.featureLayers[id];
        if (!l || !l.mb || l.mb.type === 'svg') continue; // a picture was never a target
        if (exclude.indexOf(l) !== -1 || !MB.map.hasLayer(l)) continue;
        take(catchOn(l, p, tol, on));
      }
      return best;
    },

    // The same search, with the indicator on the map kept in step: what comes back is where the thing in hand goes -
    // the catch, or the pixel itself when there is none.
    track(p, opts) {
      const hit = this.find(p, opts);
      if (hit) MB.snap.show({ snapLatLng: hit.latlng, layerInteractedWith: hit.layer, kind: hit.kind });
      else MB.snap.hide();
      this.last = hit; // (after hide, which forgets the last catch)
      return { latlng: hit ? hit.latlng : MB.map.fromScreen(p), hit };
    }
  };

  // The selected object's handles where its points are now, for a change made behind their back (the snapping
  // setting, the angle field in Properties).
  edit.refresh = function () {
    if (MB.selected && edit.handles && edit.handles.refresh) edit.handles.refresh(MB.selected);
  };
})(window.MB);
