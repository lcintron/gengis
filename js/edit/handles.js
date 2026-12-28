/* GenGIS - the handles on the object being edited: a vertex per point and a midpoint per segment, a rectangle's four
 * corners, a circle's center and the knob on its edge.
 *
 * One object at a time has them (what the Select tool picked), and they are markers of the map's own - placed by
 * their place, so the map moving or zooming carries them along with no code of ours. Dragging one is MB.edit.gesture
 * and what it catches is MB.edit.snap (js/edit/core.js), so Escape, a lost pointer, a second finger, a zoom and an
 * undo all end a drag the same way they end any other, and one gesture is one undo step.
 *
 * What each kind does:
 *   - a vertex moves its point; a right-click takes the point away, unless that would leave a line under two points
 *     or a shape under three (then the object is left as it is and says so);
 *   - a midpoint makes a point where it sits and goes on as that point's vertex - one gesture, one step;
 *   - a rectangle's corner keeps the rectangle a rectangle: the corner across from it stays where it is and the two
 *     beside it follow the rectangle's own edge directions, so a turned one stays turned;
 *   - a circle's center moves it, and the knob on its east edge is its radius.
 * A text has no handles: its box is what is written in (js/edit/text.js). A marker, a picture and a stroke of ink
 * are moved whole and have none either.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const edit = MB.edit = MB.edit || {};

  // The objects that are edited point by point, and which of those close into a ring.
  const LINEAR = ['line', 'measure-line', 'polygon', 'measure-area', 'rectangle'];
  const CLOSED = ['polygon', 'measure-area', 'rectangle'];
  const least = type => (CLOSED.includes(type) ? 3 : 2); // the fewest points such an object can be made of

  let attached = null;   // the object whose handles are out
  let marks = [];        // its handles, each with _mb: { kind, path, i }
  let onRemove = null;   // the listener that takes them off when the object leaves the map
  let parked = false;    // the box is holding a pan of its own (see moved below)
  let placedAt = null;   // the camera the handles were last placed at: { ref, at, zoom, bearing, pitch }
  let pressLive = false; // a press on a handle that has not been given up

  const deep = ll => (Array.isArray(ll) ? ll.map(deep) : L.latLng(ll.lat, ll.lng));
  // The ring or line at a path inside what getLatLngs() answered ([] is a line's own points).
  const at = (lls, path) => path.reduce((list, i) => list[i], lls);
  const samePath = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  // Halfway between two points on screen, which is the same place at every zoom: the map draws a flat, north-up
  // Mercator, where the middle of two pixels is the middle of the two places.
  const mid = (a, b) => MB.map.fromScreen(MB.map.toScreen(a).add(MB.map.toScreen(b)).divideBy(2));
  const len = p => Math.sqrt(p.x * p.x + p.y * p.y);
  const unit = p => { const n = len(p); return n > 1e-9 ? L.point(p.x / n, p.y / n) : null; };
  const along = (p, u, d) => p.add(L.point(u.x * d, u.y * d));

  // Every ring and line of an object: where it sits in getLatLngs(), its points, and whether it closes.
  function partsOf(layer) {
    const out = [], closed = CLOSED.includes(layer.mb.type);
    const walk = (list, path) => {
      if (!list || !list.length) return;
      if (MB.isLatLng(list[0])) { out.push({ path, pts: list, closed }); return; }
      list.forEach((x, i) => walk(x, path.concat(i)));
    };
    if (layer.getLatLngs) walk(layer.getLatLngs(), []);
    return out;
  }

  /* ---------------------------------------------------------------- the handles themselves */

  // A point the object really has is 14 px across; one a drag would make is smaller, so the two are told apart at a
  // glance. (The size is the icon's, which lands on the element itself - a style sheet cannot size or move one.)
  const SIZE = { vertex: 14, center: 14, radius: 14, midpoint: 10 };

  function handle(kind, ll, info) {
    const px = SIZE[kind] || 14;
    const h = L.marker(ll, {
      icon: L.divIcon({ className: 'mb-edit-h mb-' + kind, iconSize: [px, px], iconAnchor: [px / 2, px / 2] }),
      keyboard: false, zIndexOffset: 2000, bubblingMouseEvents: false, pmIgnore: true, pane: 'mb-edit'
    }).addTo(MB.map);
    h._mb = Object.assign({ kind, path: [], i: 0 }, info || {});
    // While the whole box is taking a pan, no handle is placed on its own: the box has the movement already (see
    // moved below).
    const placeOne = h._mbPlace;
    h._mbPlace = function (project, size) { if (!parked) placeOne.call(this, project, size); };
    const el = h.getElement();
    if (el) {
      // The engine pans from mousedown and touchstart, so a press that is the handle's is kept from it there rather
      // than by preventing the press itself - that would stop the browser sending any mouse event for it, and a
      // double-click on the map still zooms wherever it lands, handle or no handle. A press the editor refuses -
      // Ctrl or the right button, which turn the camera, a second finger, which pinches - is left alone, so it does
      // on a handle what it does anywhere else. A click on one is marked as the handle's (js/mapkit/html.js reads
      // this), so picking a handle up and putting it down never drops the selection, and a right-click is answered
      // below and never reaches the object's own menu.
      el._mbDisableClick = true;
      L.DomEvent.on(el, 'mousedown touchstart', e => { if (ours(e)) L.DomEvent.stopPropagation(e); });
      el.addEventListener('pointerdown', e => grab(h, e));
      el.addEventListener('contextmenu', e => rightClick(h, e));
      if (kind === 'midpoint') el.addEventListener('click', () => clicked(h));
    }
    marks.push(h);
    return h;
  }
  function drop(h) {
    if (MB.map.hasLayer(h)) MB.map.removeLayer(h);
    const i = marks.indexOf(h);
    if (i >= 0) marks.splice(i, 1);
  }
  const radiusMark = () => marks.find(m => m._mb.kind === 'radius');
  // The midpoint handles on either side of a point: the segments it starts and the one it ends.
  function midsAround(path, i, n) {
    const want = [i, (i - 1 + n) % n];
    return marks.filter(m => m._mb.kind === 'midpoint' && samePath(m._mb.path, path) && want.includes(m._mb.i));
  }

  function build(layer) {
    const t = layer.mb.type;
    if (t === 'circle') {
      handle('center', layer.getLatLng());
      handle('radius', MB.destination(layer.getLatLng(), 90, layer.getRadius()));
      return;
    }
    if (!LINEAR.includes(t)) return; // a marker, a picture, a stroke of ink: moved whole, never edited point by point
    const corners = t === 'rectangle';
    for (const part of partsOf(layer)) {
      part.pts.forEach((ll, i) => handle('vertex', ll, { path: part.path, i }));
      if (corners) continue; // four corners and nothing between them
      const n = part.pts.length, segments = part.closed ? n : n - 1;
      for (let i = 0; i < segments; i++) {
        handle('midpoint', mid(part.pts[i], part.pts[(i + 1) % n]), { path: part.path, i });
      }
    }
  }

  /* ---------------------------------------------------------------- the map moving under them
   * A handle is placed by its place, so the map carries it along with no code of ours - but the map places
   * everything it draws as HTML on every frame, and an outline of two thousand points has four thousand handles on
   * it. Writing four thousand positions a frame is most of a frame; the previous library wrote none, because it
   * moved the pane they sat in and placed them again when the map came to rest. That is what this does: while the
   * map is panning they are moved together, as one box, and each is placed again at the end.
   *
   * Only a pan: the moment the zoom changes they are placed one by one again (a scale cannot be shared out that
   * way), which is what every other frame of the app does anyway. */

  const paneEl = () => MB.map.getPane('mb-edit');
  const camera = () => ({ zoom: MB.map.getZoom(), bearing: MB.map.getBearing(), pitch: MB.map.getPitch() });

  // Every handle where its point is now, with the box they are in square again - and the camera they were placed at
  // written down, because that is what the next frame asks about.
  function place() {
    const el = paneEl();
    parked = false;
    if (el && el.style.transform) { el.style.transform = ''; el.style.willChange = ''; }
    marks.forEach(m => m.update());
    if (!marks.length) { placedAt = null; return; }
    const ref = MB.map.getCenter();
    placedAt = Object.assign({ ref, at: MB.map.toScreen(ref) }, camera());
  }

  // A frame of a movement. The box may take the whole of it only when nothing but the place the camera looks at has
  // changed since the handles were placed: a flat map, at the same zoom and bearing, moves every point on the ground
  // by the same pixels. A zoom, a turn, a tilt, and any movement while the map is tilted move each of them
  // differently, so each is placed - and so is every frame while a handle is in hand, which has to follow the
  // pointer whatever the map does under it.
  function moved() {
    if (!marks.length) return;
    const now = camera(), p = placedAt;
    const shareable = p && !MB.edit.busy() && !now.pitch &&
      p.zoom === now.zoom && p.bearing === now.bearing && p.pitch === now.pitch;
    if (!shareable) { place(); return; }
    const d = MB.map.toScreen(p.ref).subtract(p.at);
    const el = paneEl();
    if (!el) return;
    if (!parked) { parked = true; el.style.willChange = 'transform'; } // one layer, moved, rather than redrawn
    el.style.transform = 'translate3d(' + d.x + 'px,' + d.y + 'px,0)';
  }

  /* ---------------------------------------------------------------- dragging one */

  // Whether this press is the handle's at all: the rule the gesture itself starts by (js/edit/core.js), read for a
  // mouse press and for a touch alike - a touch carries no button and says it is primary in its own way.
  function ours(e) {
    if (!e) return false;
    if (e.type === 'touchstart') return !e.ctrlKey && !e.metaKey && !!(e.touches && e.touches.length === 1);
    return MB.edit.canStart(e);
  }

  function grab(h, e) {
    pressLive = false; // whatever the press before this one was, a press refused below owes its click nothing
    const layer = attached;
    if (!layer || MB.isFeatureLocked(layer)) return; // a locked object is picked and read, never reshaped
    if (!MB.edit.canStart(e)) return;                // Ctrl, the right button, a second finger: the map's, not ours
    pressLive = true;
    // The map may still be gliding from a flick: the handles are placed one by one from here on, so the one in hand
    // follows the pointer rather than the box it sits in.
    if (parked) place();
    const kind = h._mb.kind;
    if (kind === 'center') grabCenter(layer, h, e);
    else if (kind === 'radius') grabRadius(layer, h, e);
    else if (layer.mb.type === 'rectangle') grabCorner(layer, h, e);
    else grabPoint(layer, h, e);
  }

  // A midpoint clicked and not dragged: the point is made where the handle sits, as one step, and the handles come
  // out again with a vertex there. (The press is not prevented, so the browser sends this click for a mouse and for
  // a finger's tap alike.) Nothing is owed to the click that ends a drag, which has made its point already: the
  // gesture leaves its mark for exactly that (js/tools.js, afterDrag).
  function clicked(h) {
    const layer = attached, live = pressLive;
    pressLive = false;
    if (!live || !layer || MB.edit.busy() || MB.tools.afterDrag) return;
    if (!layer.getLatLngs || MB.isFeatureLocked(layer)) return;
    const work = deep(layer.getLatLngs()), pts = at(work, h._mb.path), ll = h.getLatLng();
    if (!pts) return;
    pts.splice(h._mb.i + 1, 0, L.latLng(ll.lat, ll.lng));
    layer.setLatLngs(work);
    MB.featureEdited(layer, 'edit');
    edit.handles.attach(layer); // the second click of a double-click then lands on the vertex this made, and adds nothing
  }

  // A vertex, or a midpoint that becomes one. The object is written from a working copy of its points, so the
  // snapshot the drag started with is untouched and Escape has it exactly.
  function grabPoint(layer, h, e) {
    const info = h._mb;
    const before = deep(layer.getLatLngs());
    const work = deep(layer.getLatLngs());
    let i = info.i;
    const path = info.path;
    let neighbors = [];
    MB.edit.gesture(e, {
      keepClicks: true,
      holds: () => [layer],
      start() {
        if (info.kind === 'midpoint') {
          // The point is made here, and this handle goes on as its vertex. The others would all be a place out from
          // here on, so they go until the drag is over and they are put out again.
          const pts = at(work, path), ll = h.getLatLng();
          pts.splice(i + 1, 0, L.latLng(ll.lat, ll.lng));
          i += 1;
          layer.setLatLngs(work);
          marks.slice().forEach(m => { if (m !== h) drop(m); });
        } else neighbors = midsAround(path, i, at(work, path).length);
      },
      move(p, ev) {
        const r = MB.edit.snap.track(p, { exclude: [layer], alt: !!(ev && ev.altKey) });
        const pts = at(work, path);
        pts[i] = L.latLng(r.latlng.lat, r.latlng.lng);
        layer.setLatLngs(work);
        h.setLatLng(pts[i]);
        neighbors.forEach(m => m.setLatLng(mid(pts[m._mb.i], pts[(m._mb.i + 1) % pts.length])));
        MB.featureMoving(layer);
      },
      end() { done(layer); },
      cancel(why) { undo(layer, before, why); }
    });
  }

  // A rectangle's corner: worked out from the rectangle as it was when the corner was grabbed, so a drag never
  // drifts. The corner across from it stays put; the two beside it move along the rectangle's own edge directions,
  // which is what keeps a turned rectangle turned (and square: the corner itself lands on the two together, not on
  // the pointer, so a rectangle that was a hair skewed comes back a true one).
  function cornerRing(ring, k, p) {
    if (!ring || ring.length !== 4) return null;
    const px = ring.map(ll => MB.map.toScreen(ll));
    const a = px[(k + 2) % 4];
    const u = unit(px[(k + 3) % 4].subtract(a)), v = unit(px[(k + 1) % 4].subtract(a));
    if (!u || !v) return null;
    const d = p.subtract(a), w = d.x * u.x + d.y * u.y, h = d.x * v.x + d.y * v.y;
    const out = [];
    out[(k + 2) % 4] = a;
    out[(k + 3) % 4] = along(a, u, w);
    out[(k + 1) % 4] = along(a, v, h);
    out[k] = along(along(a, u, w), v, h);
    return out.map(q => MB.map.fromScreen(q));
  }

  function grabCorner(layer, h, e) {
    const path = h._mb.path, k = h._mb.i;
    const before = deep(layer.getLatLngs());
    const work = deep(layer.getLatLngs());
    MB.edit.gesture(e, {
      keepClicks: true,
      holds: () => [layer],
      move(p, ev) {
        const r = MB.edit.snap.track(p, { exclude: [layer], alt: !!(ev && ev.altKey) });
        const next = cornerRing(at(before, path), k, MB.map.toScreen(r.latlng));
        if (!next) return;
        const ring = at(work, path);
        next.forEach((ll, idx) => { ring[idx] = ll; });
        layer.setLatLngs(work);
        marks.forEach(m => { if (m._mb.kind === 'vertex') m.setLatLng(ring[m._mb.i]); });
        MB.featureMoving(layer);
      },
      end() { done(layer); },
      cancel(why) { undo(layer, before, why); }
    });
  }

  function grabCenter(layer, h, e) {
    const before = L.latLng(layer.getLatLng().lat, layer.getLatLng().lng);
    MB.edit.gesture(e, {
      keepClicks: true,
      holds: () => [layer],
      move(p, ev) {
        const r = MB.edit.snap.track(p, { exclude: [layer], alt: !!(ev && ev.altKey) });
        layer.setLatLng(r.latlng);
        h.setLatLng(r.latlng);
        const edge = radiusMark();
        if (edge) edge.setLatLng(MB.destination(r.latlng, 90, layer.getRadius()));
        MB.featureMoving(layer);
      },
      end() { done(layer); },
      cancel(why) {
        MB.snap.hide();
        if (why === 'history') return;
        layer.setLatLng(before);
        MB.updateTooltip(layer);
        edit.handles.attach(layer);
      }
    });
  }

  // The knob on the east edge: how far it is let go from the center is the radius, so it catches what is near it
  // like anything else. It stays on the east edge, which is where it is grabbed again.
  function grabRadius(layer, h, e) {
    const before = layer.getRadius();
    MB.edit.gesture(e, {
      keepClicks: true,
      holds: () => [layer],
      move(p, ev) {
        const r = MB.edit.snap.track(p, { exclude: [layer], alt: !!(ev && ev.altKey) });
        const radius = Math.max(0.01, layer.getLatLng().distanceTo(r.latlng));
        layer.setRadius(radius);
        h.setLatLng(MB.destination(layer.getLatLng(), 90, radius));
        MB.featureMoving(layer);
      },
      end() { done(layer); },
      cancel(why) {
        MB.snap.hide();
        if (why === 'history') return;
        layer.setRadius(before);
        MB.updateTooltip(layer);
        edit.handles.attach(layer);
      }
    });
  }

  // The end of any of them: one undo step for the whole gesture, and the handles put out again where the points are
  // now (a midpoint has become a vertex, and the midpoints beside it are new).
  function done(layer) {
    pressLive = false; // the drag has made whatever point it was going to make
    MB.snap.hide();
    MB.featureEdited(layer, 'edit');
    edit.handles.attach(layer);
  }
  // Given up: the points as they were, unless an undo or a redo built the object afresh - then what the snapshot
  // holds is not what is on the map any more, and nothing may be put back.
  function undo(layer, before, why) {
    MB.snap.hide();
    if (why === 'history') return;
    layer.setLatLngs(before);
    MB.updateTooltip(layer);
    edit.handles.attach(layer);
  }

  /* ---------------------------------------------------------------- a right-click on one */

  // Never the object's menu and never the map's: a vertex goes, and every other handle does nothing at all. (Nothing
  // here takes an object off the map, whatever is right-clicked - js/features.js has the object's own menu.)
  /* A right-click on a vertex takes that vertex away - but a right-drag turns the map, wherever on the map it
   * began, and one that began on a handle must leave the handle alone. So the press is heard out first and the
   * point is taken away only if the press never became a drag (js/mapkit/map.js: whenPressEnds, pressDragged -
   * the same rule as the menu a right-click opens anywhere else). The browser's own menu is kept away either way.
   */
  function rightClick(h, e) {
    e.preventDefault();
    e.stopPropagation();
    if (MB.map.whenPressEnds) MB.map.whenPressEnds(() => { if (!MB.map.pressDragged()) removeVertex(h); });
    else removeVertex(h);
  }
  function removeVertex(h) {
    const layer = attached;
    if (!layer || h._mb.kind !== 'vertex' || MB.isFeatureLocked(layer)) return;
    if (layer.mb.type === 'rectangle') { MB.toast('A rectangle keeps its four corners'); return; }
    const work = deep(layer.getLatLngs());
    const pts = at(work, h._mb.path);
    const closed = CLOSED.includes(layer.mb.type), fewest = least(layer.mb.type);
    if (pts.length <= fewest) {
      MB.toast(`A ${closed ? 'shape' : 'line'} needs at least ${fewest} points: delete the whole object instead`, 3500);
      return;
    }
    pts.splice(h._mb.i, 1);
    layer.setLatLngs(work);
    MB.featureEdited(layer, 'edit');
    edit.handles.attach(layer);
  }

  /* ---------------------------------------------------------------- what the app asks of all this */

  edit.handles = {
    get attached() { return attached; },
    get marks() { return marks.slice(); }, // (the tests read what is out; nothing in the app does)

    init() {
      // A box of their own, above what the map draws and below the snap ring, so they can be moved as one while the
      // map is panned (park above) without carrying every other marker with them.
      const pane = MB.map.createPane('mb-edit');
      pane.style.zIndex = 620;
      MB.map.on('move zoom rotate pitch', moved);
      MB.map.on('moveend zoomend rotateend pitchend viewreset resize', place);
      // Escape with a handle pressed but not yet dragged: the press is given up, and the point a midpoint would have
      // made is not made (the gesture itself says nothing, having never begun). Capture, and before any gesture's
      // own listener, so the key is seen whatever that does with it.
      window.addEventListener('keydown', e => { if (e.key === 'Escape') pressLive = false; }, true);
      // An undo or a redo builds the objects afresh: handles still out belong to an object that is no longer the
      // project's, and there is nothing of it left to place them from.
      MB.on('history', () => { if (attached && MB.featureLayers[attached.mb.id] !== attached) edit.handles.detach(); });
    },

    // The handles of this object, and no other's. A text is not given any: what is written in is its box.
    attach(layer) {
      this.detach();
      if (!layer || !layer.mb || !MB.map.hasLayer(layer)) return;
      attached = layer;
      onRemove = () => edit.handles.detach();
      layer.on('remove', onRemove);
      if (layer.mb.type === 'text') {
        try { if (layer.pm && layer.pm.enable) layer.pm.enable(); } catch (err) { console.warn(err); }
        return;
      }
      build(layer);
      place(); // (which writes down the camera they stand at: every frame of a movement is read against it)
    },

    detach() {
      const layer = attached;
      attached = null;
      marks.slice().forEach(drop);
      parked = false;                                      // (nothing is left of a pan in hand: the box is square again)
      placedAt = null;
      const pane = MB.map.getPane && paneEl();
      if (pane) { pane.style.transform = ''; pane.style.willChange = ''; }
      if (!layer) return;
      if (onRemove) layer.off('remove', onRemove);
      onRemove = null;
      if (layer.mb.type === 'text') {
        try { if (layer.pm && layer.pm.disable) layer.pm.disable(); } catch (err) { console.warn(err); }
      }
    },

    // Where its points are now, for a change made behind the handles' back (the angle field in Properties, the
    // snapping setting, an undo). A text is left alone: putting its box out again would take the caret out of it.
    refresh(layer) {
      if (!layer || layer !== attached || layer.mb.type === 'text') return;
      this.attach(layer);
    }
  };
})(window.MB);
