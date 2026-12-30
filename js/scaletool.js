/* GenGIS - the Scale tool: a box with eight handles around the selection (an object, or a layer's group); dragging
   one resizes it, and dragging the round knob above the box turns it. A group is also moved as one here (the Move
   tool). */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // Handles: where each sits on the box, as which way it pulls (-1 left/top, 1 right/bottom, 0 neither).
  const HANDLES = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };
  const MIN = 4; // px: the smallest a selection can be scaled down to, across
  const SNAP_DEG = 15; // the steps a turn takes with Shift held

  // Objects that keep their proportions whatever the handle: a circle stays round, a text, an image and an icon
  // marker keep their shape, and a rectangle at an angle to the box stays a rectangle (stretched one way only it
  // would skew into a parallelogram). A selection with one of them scales alike both ways.
  const turnedRect = layer => layer.mb.type === 'rectangle' && layer.getLatLngs && !uprightRect(layer.getLatLngs()[0] || []);
  // Upright on the plane it is scaled in: north-up that is upright against north, and on a turned map an ordinary
  // rectangle is at an angle while one turned with the map is not. (The slant let through, a ten-thousandth of the
  // edge, is less than the seven decimals of a project file leave in a small rectangle.)
  function uprightRect(ring) {
    if (!MB.map.getBearing()) return MB.isAxisRect(ring);
    const pts = ring.map(cp);
    return pts.length > 2 && pts.every((a, i) => {
      const b = pts[(i + 1) % pts.length], dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      return Math.min(dx, dy) <= Math.max(dx, dy) * 1e-4;
    });
  }
  const iconMarker = layer => layer.mb.type === 'marker' && MB.markerShape(layer.mb.style) === 'icon';
  const uniform = layer => ['circle', 'text', 'svg'].includes(layer.mb.type) || turnedRect(layer) || iconMarker(layer);
  // The plain markers are symbols of a fixed size: nothing to scale (in a group they move with it). An icon marker
  // is scaled, as its size in px (markerSize).
  MB.canScale = layer => !!layer && !!layer.mb && (layer.mb.type !== 'marker' || iconMarker(layer));

  /* Pixels of the plane of the ground, unrounded, and back again (js/mapkit/map.js, toPlane/fromPlane): the map as
   * it would be drawn flat at the same bearing and center. Moving, scaling and turning a selection are similarities
   * of the ground, and the same arithmetic in screen pixels is one only while the map is flat - tilted, an object
   * dragged across the screen came up short of the pointer by the foreshortening, and a box pulled by a handle grew
   * by different amounts at its near and its far edge.
   * North-up and flat a pixel of the plane is a pixel of the screen, the same number, so nothing about a flat map
   * changes. The exception is the box with its handles, which is an element of the page: it is placed in screen
   * pixels (place).
   * (The rounded answers are not used: they put every vertex on the pixel grid, which when zoomed out is half a
   * pixel's worth of ground per scaling.)
   */
  const cp = ll => MB.map.toPlane(ll);
  const ll = p => MB.map.fromPlane(p);
  const screenCp = ll => MB.map.toScreen(ll);
  // A pixel of the screen on the plane, and the other way round (js/mapkit/map.js: the same pixel while flat).
  const planeOf = (p, level) => MB.map.planeOf(p, level);
  const screenOf = p => MB.map.screenOf(p);
  // Whether the two are the same pixel at all: flat and north-up they are, and every conversion below is left out.
  const turnedMap = () => !!(MB.map.getBearing() || MB.map.getPitch());
  // A box of screen pixels as a box of the plane: its four corners, and the box around them (a turned box).
  function planeBox(b) {
    if (!b || !turnedMap()) return b;
    if (!Number.isFinite(b.x0) || !Number.isFinite(b.y0) || !Number.isFinite(b.x1) || !Number.isFinite(b.y1)) return b; // a box of nothing
    const pts = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map(([x, y]) => planeOf(MB.kit.point(x, y)));
    return { x0: Math.min(...pts.map(q => q.x)), y0: Math.min(...pts.map(q => q.y)),
      x1: Math.max(...pts.map(q => q.x)), y1: Math.max(...pts.map(q => q.y)) };
  }
  const mapNested = (a, fn) => Array.isArray(a) ? a.map(x => mapNested(x, fn)) : fn(a);
  // The map's own pointer and keyboard handlers, off while a selection is dragged (a drag works in screen pixels at
  // the zoom it started at).
  const HANDLERS = ['dragging', 'scrollWheelZoom', 'doubleClickZoom', 'touchZoom', 'boxZoom', 'keyboard'];
  const handlersOff = () => { const off = HANDLERS.filter(k => MB.map[k] && MB.map[k].enabled()); off.forEach(k => MB.map[k].disable()); return off; };
  const handlersOn = off => (off || []).forEach(k => MB.map[k].enable());

  // A picture on the ground is moved by a handle of its own (js/features.js): it stays on its picture when the
  // picture is moved or resized by something else.
  function followHandle(layer) {
    if (layer._mbHandle && layer.getBounds) layer._mbHandle.setLatLng(layer.getBounds().getCenter());
  }

  // What an element covers on screen, in container pixels (a turned one's box is bigger than the element itself).
  // A page element is placed on screen whatever the map does, so its box is read there and carried over.
  function elRect(el, plane) {
    const r = el.getBoundingClientRect(), m = MB.map.getContainer().getBoundingClientRect();
    const box = { x0: r.left - m.left, y0: r.top - m.top, x1: r.right - m.left, y1: r.bottom - m.top };
    return plane ? planeBox(box) : box;
  }

  // Around no point at all yet, and around one more.
  const nothing = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const widen = (u, q) => { u.x0 = Math.min(u.x0, q.x); u.y0 = Math.min(u.y0, q.y); u.x1 = Math.max(u.x1, q.x); u.y1 = Math.max(u.y1, q.y); };
  // The box around every point something is made of: the two corners of its bounds are the box it covers only while
  // the map is north-up - turned, a shape's own corners are nowhere near the corners of its north-up bounds.
  function boxAround(latlngs, to) {
    const u = nothing();
    const walk = a => { if (Array.isArray(a)) a.forEach(walk); else widen(u, to(a)); };
    walk(latlngs);
    return u.x1 >= u.x0 ? u : null;
  }
  // The same on the screen. What a tilted camera has behind it is cut off (js/mapkit/draw.js, screenSides), and the
  // box says so: `cut` - around nothing where all of it is behind.
  function screenBox(latlngs, closed) {
    if (!MB.map.getPitch()) return boxAround(latlngs, screenCp);
    const u = nothing();
    const walk = a => {
      if (Array.isArray(a[0])) { a.forEach(walk); return; }
      if (!a.length) return;
      const path = a.length > 1 ? a : [a[0], a[0]], sides = MB.map.screenSides(path, closed);
      if (sides.length < path.length - (closed ? 0 : 1)) u.cut = true;
      sides.forEach(s => { widen(u, s.a); widen(u, s.b); if (s.i < 0 || s.j < 0) u.cut = true; });
    };
    walk(latlngs);
    return u.cut || u.x1 >= u.x0 ? u : null;
  }

  // An object's box: on the plane of the ground, which is what the drag works in, or in screen pixels where the
  // box itself is to be drawn (place). Its geometry's bounds, or what a point object shows.
  function rectOf(layer, plane) {
    const to = plane ? cp : screenCp, around = (lls, closed) => (plane ? boxAround(lls, cp) : screenBox(lls, closed));
    if (layer instanceof MB.kit.Circle) {
      // Turned or tilted, the box around the ring the map draws it as (js/mapkit/draw.js): its east edge is not
      // the right-hand one there, nor is a tilted one as tall as it is wide.
      if (turnedMap()) return around(MB.kit.draw.circleRing(layer.getLatLng(), layer.getRadius()).map(([lng, lat]) => MB.kit.latLng(lat, lng)));
      // North-up and flat, its own half width and height about its center. (Worked out in the projection, so a
      // circle reaching past the 180° line is as wide as any other.)
      const c = to(layer.getLatLng()), s = MB.kit.circleShape(layer.getLatLng(), layer.getRadius()), k = Math.pow(2, MB.map.getZoom() - s.zoom);
      return { x0: c.x - s.rx * k, y0: c.y - s.ry * k, x1: c.x + s.rx * k, y1: c.y + s.ry * k };
    }
    if (layer.getLatLngs) return around(layer.getLatLngs(), layer instanceof MB.kit.Polygon);
    if (layer.getBounds && !(layer instanceof MB.kit.Marker)) {
      if (turnedMap()) return around(MB.kit.draw.groundCorners(layer) || [], true); // the corners the map draws it at
      // a turned ground image: its bounds are still upright, so what it covers is where the map draws its corners
      const turned = layer.mb.type === 'svg' && layer.setBounds && MB.normAngle(layer.mb.svg && layer.mb.svg.rotation);
      const px = turned && MB.map.hasLayer(layer) && layer.pxBounds && layer.pxBounds();
      if (px && px.isValid()) return { x0: px.min.x, y0: px.min.y, x1: px.max.x, y1: px.max.y };
      const b = layer.getBounds();
      if (!b.isValid()) return null;
      const a = to(b.getNorthWest()), c = to(b.getSouthEast());
      return { x0: a.x, y0: a.y, x1: c.x, y1: c.y };
    }
    if (!MB.map.hasLayer(layer)) return null; // a point object hidden: nothing drawn to measure
    const el = layer.mb.type === 'text' ? layer.textBox && layer.textBox.area : layer.getElement && layer.getElement();
    const shown = el && (el.querySelector && el.querySelector('img, svg')) || el;
    if (!shown) return null;
    // Outside the view an element is hidden where it last was (js/mapkit/html.js): its box is carried to its place.
    const left = MB.map.hiddenAt(layer);
    if (!left) return elRect(shown, plane);
    const front = plane || screenBox([layer.getLatLng()]);
    if (front.cut) return front;
    const r = elRect(shown), d = to(layer.getLatLng()).subtract(left);
    return { x0: r.x0 + d.x, y0: r.y0 + d.y, x1: r.x1 + d.x, y1: r.y1 + d.y };
  }
  // Whether a circle on a turned or tilted map adds nothing to a box, told by the four corners of the upright box
  // around it: far quicker than its whole ring (rectOf), and among many circles nearly every one is inside already.
  // One wholly behind the camera adds only that (`cut`).
  function circleInside(u, circle, plane) {
    const b = circle.getBounds(), corners = [b.getNorthWest(), b.getNorthEast(), b.getSouthEast(), b.getSouthWest()];
    const q = plane ? boxAround(corners, cp) : screenBox(corners, true);
    if (!q) return false;
    if (q.cut) { if (q.x1 >= q.x0) return false; u.cut = true; return true; }
    return q.x0 >= u.x0 && q.x1 <= u.x1 && q.y0 >= u.y0 && q.y1 <= u.y1;
  }
  // The box around several (the shown ones), `cut` where one of them reaches behind the camera (screenBox).
  function unionRect(layers, plane) {
    let u = null;
    const turned = turnedMap();
    layers.forEach(l => {
      if (!MB.map.hasLayer(l)) return;
      if (turned && u && l instanceof MB.kit.Circle && circleInside(u, l, plane)) return;
      const r = rectOf(l, plane);
      if (!r) return;
      u = u ? { x0: Math.min(u.x0, r.x0), y0: Math.min(u.y0, r.y0), x1: Math.max(u.x1, r.x1), y1: Math.max(u.y1, r.y1), cut: u.cut || r.cut } : r;
    });
    return u && u.x1 >= u.x0 ? u : null;
  }

  // The part of a box that is on the screen, clear of what lies over the map there (js/grids.js) and with room for the
  // knob above it. Null: none of it is.
  const KNOB_ROOM = 48, EDGE = 12, LEAST = 40; // px
  function inReach(r) {
    const size = MB.map.getSize();
    if (r.x1 < 0 || r.y1 < 0 || r.x0 > size.x || r.y0 > size.y) return null;
    const within = (l, t, right, b) => {
      const x = v => Math.max(l, Math.min(right, v)), y = v => Math.max(t, Math.min(b, v));
      return { x0: x(r.x0), y0: y(r.y0), x1: x(r.x1), y1: y(r.y1) };
    };
    const a = MB.grids.safeArea(), hint = Math.max(0, ...a.avoid.map(h => h.y1)); // (the tool hint, at the top)
    const clear = within(a.l + 6, hint + KNOB_ROOM, a.r - 6, a.b - 6);
    if (clear.x1 - clear.x0 >= LEAST && clear.y1 - clear.y0 >= LEAST) return clear;
    return within(EDGE, KNOB_ROOM, size.x - EDGE, size.y - EDGE); // it is under a panel: where it is, then
  }

  // What an object is now (on screen, and as it is on the map, for Esc to put back exactly).
  function snapshot(layer) {
    const t = layer.mb.type, sn = { layer, r: rectOf(layer, true) };
    if (t === 'circle') { sn.center = cp(layer.getLatLng()); sn.radius = layer.getRadius(); }
    else if (t === 'text') { sn.pos = cp(layer.getLatLng()); sn.size = MB.textShownSize(layer.mb.style); }
    else if (t === 'svg') { sn.pos = cp(MB.svgCenter(layer)); sn.width = +layer.mb.svg.width; }
    else if (t === 'marker') { sn.pos = cp(layer.getLatLng()); if (iconMarker(layer)) sn.size = MB.markerSize(layer.mb.style); } // an icon marker is resized too
    else sn.pts = mapNested(layer.getLatLngs(), cp);
    if (MB.hasRotation(layer)) sn.rot = MB.getRotation(layer); // its own angle, turned along with its place
    sn.orig = { lls: layer.getLatLngs && !(layer instanceof MB.kit.Circle) ? mapNested(layer.getLatLngs(), p => MB.kit.latLng(p.lat, p.lng)) : null,
      ll: layer.getLatLng ? MB.kit.latLng(layer.getLatLng()) : null, radius: layer.getRadius ? layer.getRadius() : null,
      bounds: t === 'svg' && layer.setBounds ? MB.kit.latLngBounds(layer.getBounds().getSouthWest(), layer.getBounds().getNorthEast()) : null,
      style: MB.deepClone(layer.mb.style), svgWidth: t === 'svg' ? layer.mb.svg.width : null };
    return sn;
  }

  // The object as snapshotted, its points through `to` (screen pixels) and its sizes times s. `lone`: the only object
  // being scaled, so its own size is what the box follows; in a group its place moves as every other point does.
  // (ax, ay): the point that stays put, for a lone text (whose box does not grow quite in step with its font: its
  // padding stays, sizes are whole pixels, so it is moved to keep that point's place on its box) and for a lone icon
  // marker (whose size stops at its limits).
  function transform(sn, to, s, ax, ay, lone) {
    const layer = sn.layer, t = layer.mb.type;
    if (t === 'circle') { layer.setLatLng(ll(to(sn.center))); layer.setRadius(Math.max(0.01, sn.radius * s)); }
    else if (t === 'marker') {
      // an icon marker: its size in px, between 6 and 96. Scaled on its own, its place follows the size it really
      // takes, so the corner opposite the handle stays put once the size has stopped growing (in a group it keeps
      // moving with the group: the others still scale by the group's own factor).
      const size = sn.size && s !== 1 ? Math.max(6, Math.min(96, Math.round(sn.size * s))) : 0;
      const es = size && lone ? size / sn.size : s; // the factor its place really takes (an icon marker is scaled alike both ways)
      layer.setLatLng(ll(es === s ? to(sn.pos) : MB.kit.point(ax + (sn.pos.x - ax) * es, ay + (sn.pos.y - ay) * es)));
      if (size) MB.applyStyle(layer, { markerSize: size }, { noCommit: true });
    }
    else if (t === 'text') {
      if (s === 1) layer.setLatLng(ll(to(sn.pos)));
      else {
        MB.applyStyle(layer, { textSize: Math.max(4, Math.min(400, Math.round(sn.size * s))) }, { noCommit: true });
        layer.setLatLng(ll(to(sn.pos)));
        const r0 = lone && sn.r, r1 = r0 && rectOf(layer, true);
        if (r1) {
          const fx = (ax - r0.x0) / ((r0.x1 - r0.x0) || 1), fy = (ay - r0.y0) / ((r0.y1 - r0.y0) || 1);
          const want = to(MB.kit.point(r0.x0 + fx * (r0.x1 - r0.x0), r0.y0 + fy * (r0.y1 - r0.y0))); // where that point of the box goes
          const p = cp(layer.getLatLng());
          layer.setLatLng(ll(MB.kit.point(p.x + (want.x - fx * (r1.x1 - r1.x0)) - r1.x0, p.y + (want.y - fy * (r1.y1 - r1.y0)) - r1.y0)));
        }
      }
    } else if (t === 'svg') {
      if (s !== 1) layer.mb.svg.width = Math.max(layer.setBounds ? 0.1 : 4, +(sn.width * s).toFixed(2)); // meters on the ground, or pixels
      if (layer.setBounds) {
        const lib = MB.state.svgLibrary[layer.mb.svg.svgId] || { aspect: 1 };
        layer.setBounds(MB.boundsAround(ll(to(sn.pos)), layer.mb.svg.width, layer.mb.svg.width / (lib.aspect || 1)));
      } else layer.setLatLng(ll(to(sn.pos)));
      if (s !== 1) MB.refreshSvg(layer); // resized: its icon redrawn (a move only moves it)
    } else layer.setLatLngs(mapNested(sn.pts, p => ll(to(p))));
    MB.updateTooltip(layer);
    followHandle(layer);
  }

  function restore(sn) {
    const layer = sn.layer, o = sn.orig, t = layer.mb.type;
    if (t === 'circle') { layer.setLatLng(o.ll); layer.setRadius(o.radius); }
    else if (t === 'text') { Object.assign(layer.mb.style, o.style); MB.applyTextStyle(layer); layer.setLatLng(o.ll); }
    else if (t === 'svg') { layer.mb.svg.width = o.svgWidth; if (o.bounds) layer.setBounds(o.bounds); else layer.setLatLng(o.ll); MB.refreshSvg(layer); }
    else if (t === 'marker') {
      layer.setLatLng(o.ll);
      if (sn.size) { // an icon marker: the size it was (gone again when it had none of its own)
        if ('markerSize' in o.style) layer.mb.style.markerSize = o.style.markerSize; else delete layer.mb.style.markerSize;
        MB.applyStyle(layer, {}, { noCommit: true });
      }
    }
    else layer.setLatLngs(o.lls);
    if (sn.rot != null) MB.setRotation(layer, sn.rot); // as far turned as it was
    MB.updateTooltip(layer);
    followHandle(layer);
  }

  // The angle an object itself is at, for a turn to be snapped to whole 15° (a text's or an image's own angle, a
  // rectangle's first edge); null for an object with no angle of its own, whose turn is snapped instead.
  function startAngle(layer) {
    const t = layer.mb.type;
    if (MB.hasRotation(layer)) return MB.getRotation(layer);
    if (t === 'rectangle' && layer.getLatLngs) return MB.ringAngle((layer.getLatLngs() || [])[0] || []);
    return null;
  }
  // (A rectangle whose corners were just turned keeps no angle of its own: the one its corner handle is dragged by
  // is read off the corners at the grab, MB.ringAngle - js/edit/handles.js.)

  // Where the pointer is, in container pixels, and where that is on the plane of the ground.
  function pointerPx(e) {
    const m = MB.map.getContainer().getBoundingClientRect();
    return MB.kit.point(e.clientX - m.left, e.clientY - m.top);
  }
  // `level`: read at the height of what is held, as all of one pull at a handle is (levelOf).
  const pointerPlane = (e, level) => planeOf(pointerPx(e), level);
  const levelOf = r => (MB.map.hasTerrain && MB.map.hasTerrain() ? ll(MB.kit.point((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)) : null);
  const onePoint = l => l.mb.type === 'marker' || l.mb.type === 'text';
  const holdGround = on => { if (MB.map.holdGround) MB.map.holdGround(on, 'scale'); }; // (no heights arrive under what is being changed)

  MB.scaler = {
    targets: [], box: null, drag: null,

    init() {
      const box = this.box = document.createElement('div');
      box.className = 'mb-scale-box';
      box.innerHTML = Object.keys(HANDLES).map(h => `<span class="mb-scale-h" data-h="${h}"></span>`).join('')
        + '<span class="mb-rot-h" data-h="rot" title="Rotate (Shift: 15° steps)" aria-label="Rotate"></span>';
      MB.map.getContainer().appendChild(box);
      MB.kit.DomEvent.disableClickPropagation(box); // a handle is not a click on the map (which would deselect)
      MB.kit.DomEvent.disableScrollPropagation(box);
      box.querySelectorAll('.mb-scale-h').forEach(h => h.addEventListener('pointerdown', e => this.start(e, h.dataset.h)));
      box.querySelector('.mb-rot-h').addEventListener('pointerdown', e => this.startRotate(e));
      this.tip = document.createElement('div'); // the angle beside the pointer while turning
      this.tip.className = 'mb-measure-tip';
      MB.map.getContainer().appendChild(this.tip);
      MB.map.on('move zoomend viewreset resize', () => this.place());
      MB.map.on('zoomstart', () => { if (this.drag) this.cancel(); if (this.targets.length) box.style.display = 'none'; }); // e.g. a zoom button
      MB.on('featurechange', l => { if (this.targets.includes(l) && !this.drag) this.place(); });
      MB.on('history', () => { if (this.targets.some(l => MB.featureLayers[l.mb.id] !== l)) this.detach(); else this.place(); });
      MB.groupDrag.init();
    },

    // Show the box around the selection: an object, or a group's objects. opts.frame: the box alone, no handles
    // (the Move tool shows what it moves the same way).
    attach(layers, opts) {
      this.detach();
      const frame = !!(opts && opts.frame);
      layers = [].concat(layers).filter(Boolean);
      if (!frame && layers.length === 1 && !MB.canScale(layers[0])) { MB.toast('Markers have a fixed size: pick a line, shape, text, image or icon marker to scale'); return; }
      this.targets = layers;
      this.frame = frame;
      this.box.classList.toggle('frame', frame);
      // nothing to turn: the Move tool's frame, or a lone circle (round already) or plain marker (a pin stands upright)
      this.box.classList.toggle('no-rotate', frame || (layers.length === 1 && !MB.canRotate(layers[0])));
      this.place();
    },
    // The box follows an object being dragged (the Move tool's drag of one object).
    follow(layer) { if (!this.drag && this.targets.includes(layer)) this.place(); },

    detach() {
      if (this.drag) this.cancel();
      this.targets = []; this.frame = false;
      if (this.box) this.box.style.display = 'none';
    },

    place() {
      const box = this.box;
      if (!box) return;
      let r = this.targets.length ? unionRect(this.targets) : null;
      // A selection that reaches behind a tilted camera has no box on the screen that is all of it: its edges are so
      // far off that no handle could be reached. The box is around what is on the screen then, and a handle still
      // pulls the side of the whole selection (start: what a drag measures is on the plane of the ground).
      if (r && r.cut) r = inReach(r);
      if (!r) { box.style.display = 'none'; return; }
      box.classList.toggle('below', r.y0 < 48); // no room above (a coarse pointer's knob sits 36 px out): it hangs under the box instead
      Object.assign(box.style, { display: 'block', left: r.x0 + 'px', top: r.y0 + 'px', width: Math.max(0, r.x1 - r.x0) + 'px', height: Math.max(0, r.y1 - r.y0) + 'px' });
    },

    // A handle grabbed: what the selection is now (on screen), so every step scales from there.
    start(e, h) {
      if (this.drag) return; // a second finger on another handle: the drag under way keeps its listeners and the map's
      const targets = this.targets;
      if (!targets.length || !MB.edit.canStart(e) || this.frame) return; // (Ctrl or the right button is the camera's)
      if (targets.some(l => MB.isFeatureLocked(l))) { MB.toast(targets.length > 1 ? 'The layer is locked' : 'Object is locked'); return; }
      e.preventDefault(); e.stopPropagation();
      holdGround(true);
      const pr = unionRect(targets, true);
      if (!pr) { holdGround(false); return; }
      // Where it was grabbed, from the box's side or corner it moves: a grab is not yet a resize. On the plane, as
      // everything a drag measures - tilted, the box on screen has its corners on other ground than this one.
      const level = levelOf(pr), p = pointerPlane(e, level), [dx, dy] = HANDLES[h];
      const grab = { x: dx ? p.x - (dx > 0 ? pr.x1 : pr.x0) : 0, y: dy ? p.y - (dy > 0 ? pr.y1 : pr.y0) : 0 };
      this.drag = { h, pr, grab, level, snaps: targets.map(snapshot), uniform: targets.some(uniform), pointer: e.pointerId, last: e };
      this.listen(e);
    },

    // The knob grabbed: the selection turns about the middle of its box, from the angle the pointer is at now.
    startRotate(e) {
      if (this.drag) return; // likewise: the knob grabbed mid-drag changes nothing
      const targets = this.targets;
      if (!targets.length || !MB.edit.canStart(e) || this.frame) return;
      if (targets.some(l => MB.isFeatureLocked(l))) { MB.toast(targets.length > 1 ? 'The layer is locked' : 'Object is locked'); return; }
      e.preventDefault(); e.stopPropagation();
      holdGround(true);
      const r = unionRect(targets, true);
      if (!r) { holdGround(false); return; }
      const pivot = MB.kit.point((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2), level = levelOf(r), p = pointerPlane(e, level);
      this.drag = {
        rot: true, r, pivot, level, grab: p, a0: Math.atan2(p.y - pivot.y, p.x - pivot.x) * 180 / Math.PI,
        base: targets.length === 1 ? startAngle(targets[0]) : null, // the angle it is at, for Shift to snap the turn to whole steps
        snaps: targets.map(snapshot), pointer: e.pointerId, last: e
      };
      this.listen(e);
    },

    // What a drag of a handle or of the knob shares: the pointer captured, the map's own handlers off, and the
    // window listening for the pointer, for Shift and Alt (they act as soon as they are pressed, without moving)
    // and for Esc (which puts the selection back). A pointer that is lost and a window that loses the keyboard put
    // the selection back as well: a drag nobody ended is not a drag the user finished.
    listen(e) {
      try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* the pointer is gone already: the window listeners still follow it */ }
      this.handlersOff = handlersOff();
      this.box.classList.add('dragging');
      const apply = ev => (this.drag.rot ? this.applyRotate(ev) : this.apply(ev));
      this._move = ev => { if (ev.pointerId === this.drag.pointer) { this.drag.last = ev; apply(ev); } };
      this._up = ev => { if (ev.pointerId === this.drag.pointer) this.end(); };
      this._lost = ev => { if (!ev || ev.pointerId === undefined || ev.pointerId === this.drag.pointer) this.cancel(); };
      this._key = ev => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.cancel(); return; }
        if (ev.key === 'Shift' || ev.key === 'Alt') {
          ev.preventDefault(); // Alt would open the window menu
          const l = this.drag.last;
          apply({ clientX: l.clientX, clientY: l.clientY, shiftKey: ev.type === 'keydown' ? ev.key === 'Shift' || ev.shiftKey : ev.key !== 'Shift' && ev.shiftKey,
            altKey: ev.type === 'keydown' ? ev.key === 'Alt' || ev.altKey : ev.key !== 'Alt' && ev.altKey });
        }
      };
      window.addEventListener('pointermove', this._move);
      window.addEventListener('pointerup', this._up);
      window.addEventListener('pointercancel', this._lost);
      window.addEventListener('blur', this._lost);
      window.addEventListener('keydown', this._key, true);
      window.addEventListener('keyup', this._key, true);
    },

    // Scale for the pointer at e: the handle pulls its sides, the opposite ones stay (Alt: the center stays); Shift,
    // or a selection with an object that keeps its shape, scales both ways alike.
    apply(e) {
      const d = this.drag, r = d.pr, [dx, dy] = HANDLES[d.h];
      // The pointer, less where on the handle it was grabbed, on the plane of the ground.
      const pp = pointerPlane(e, d.level), px = pp.x - d.grab.x, py = pp.y - d.grab.y;
      const alt = !!e.altKey, w0 = r.x1 - r.x0, h0 = r.y1 - r.y0, cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
      const ax = alt || !dx ? cx : dx > 0 ? r.x0 : r.x1, ay = alt || !dy ? cy : dy > 0 ? r.y0 : r.y1;
      // the new size across each pulled side, over the old (null: this handle does not pull that way, or the selection has no size that way)
      const factor = (p, a, dir, size) => !dir || size < 1 ? null : Math.max(MIN, dir * (p - a) * (alt ? 2 : 1)) / size;
      let sx = factor(px, ax, dx, w0), sy = factor(py, ay, dy, h0);
      if (sx == null && sy == null) return;
      if (e.shiftKey || d.uniform) { const s = sx != null && sy != null ? Math.max(sx, sy) : (sx != null ? sx : sy); sx = sy = s; }
      else { if (sx == null) sx = 1; if (sy == null) sy = 1; }
      d.moved = true;
      this.scale(sx, sy, ax, ay);
    },

    // The selection as it was when the handle was grabbed, scaled by sx, sy about the point (ax, ay) on the plane.
    scale(sx, sy, ax, ay) {
      const to = p => MB.kit.point(ax + (p.x - ax) * sx, ay + (p.y - ay) * sy);
      const lone = this.drag.snaps.length === 1; // one object: the box is its own, so a size that stops stops its place too
      this.drag.snaps.forEach(sn => transform(sn, to, sx, ax, ay, lone));
      this.place();
    },

    // Turn the selection for the pointer at e: by as far as the pointer has swung round the pivot since the grab.
    // Shift turns in 15° steps — of the angle the object ends up at, for one object that has an angle of its own
    // (so it lands on 0°, 15°, 30°…), of the turn itself for a line, a shape or a group.
    applyRotate(e) {
      const d = this.drag, pivot = d.pivot, p = pointerPlane(e, d.level);
      if (!d.moved && Math.abs(p.x - d.grab.x) + Math.abs(p.y - d.grab.y) < 3) return; // a press on the knob, not a turn
      d.moved = true;
      let delta = MB.normAngle(Math.atan2(p.y - pivot.y, p.x - pivot.x) * 180 / Math.PI - d.a0);
      if (e.shiftKey) delta = d.base == null ? MB.snapAngle(delta, SNAP_DEG) : MB.normAngle(MB.snapAngle(d.base + delta, SNAP_DEG) - d.base);
      this.rotate(delta);
      this.showAngle(pointerPx(e), delta, d.base); // the readout is beside the pointer, which is on the screen
    },

    // The selection as it was when the knob was grabbed, turned by deg about the pivot - on the plane of the
    // ground, so what turns is the ground and not the picture of it.
    rotate(deg) {
      const d = this.drag, pivot = d.pivot;
      d.angle = deg; // how far it ended up turned (nothing to save if that is nothing)
      const to = p => { const q = MB.rotateXY(p.x, p.y, pivot.x, pivot.y, deg); return MB.kit.point(q[0], q[1]); };
      d.snaps.forEach(sn => {
        transform(sn, to, 1); // its points (and its place) turned about the pivot
        if (sn.rot != null) MB.setRotation(sn.layer, sn.rot + deg); // and a text or an image turned about its own middle
      });
      this.place();
    },

    // The angle beside the pointer while turning (as the measuring tools show their readout).
    showAngle(p, delta, base) {
      const tip = this.tip;
      if (!tip) return;
      const turn = Math.round(MB.normAngle(delta));
      tip.innerHTML = base == null ? `<b>${turn}°</b>` : `<b>${Math.round(MB.normAngle(base + delta))}°</b><br><span class="dim">turned ${turn}°</span>`;
      tip.style.display = 'block';
      const size = MB.map.getSize(), w = tip.offsetWidth, h = tip.offsetHeight; // beside the pointer, on the side where it fits
      tip.style.left = (p.x + 16 + w > size.x ? p.x - 16 - w : p.x + 16) + 'px';
      tip.style.top = (p.y + 16 + h > size.y ? p.y - 16 - h : p.y + 16) + 'px';
    },

    // Turn one object by deg about the middle of its box (the angle field in Properties): the geometry only, with
    // nothing committed — the caller saves it.
    rotateBy(layer, deg) {
      const a = MB.normAngle(deg);
      if (!a || !layer || !MB.canRotate(layer) || this.drag) return;
      const r = rectOf(layer, true);
      if (!r) return;
      const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
      const sn = snapshot(layer);
      transform(sn, p => { const q = MB.rotateXY(p.x, p.y, cx, cy, a); return MB.kit.point(q[0], q[1]); }, 1);
      if (sn.rot != null) MB.setRotation(layer, sn.rot + a);
      MB.updateTooltip(layer);
      this.follow(layer);
    },

    end() {
      const d = this.drag;
      this.stopDrag();
      if (!d || !d.moved || !this.targets.length) return;
      // turned back to where it started (Shift snapping does that): put back exactly as it was, nothing to save
      if (d.rot && !MB.normAngle(d.angle)) { d.snaps.forEach(restore); this.place(); return; }
      this.targets.forEach(l => MB.emit('featurechange', l));
      MB.commit((d.rot ? 'rotate' : 'scale') + (this.targets.length > 1 ? ' group' : ''));
    },

    // Esc, a lost pointer, a window that lost the keyboard, a zoom: the selection as it was.
    cancel() {
      if (!this.drag) return;
      if (this.drag.moved) this.drag.snaps.forEach(restore);
      this.stopDrag();
      this.place();
    },

    stopDrag() {
      if (!this.drag) return;
      window.removeEventListener('pointermove', this._move);
      window.removeEventListener('pointerup', this._up);
      window.removeEventListener('pointercancel', this._lost);
      window.removeEventListener('blur', this._lost);
      window.removeEventListener('keydown', this._key, true);
      window.removeEventListener('keyup', this._key, true);
      handlersOn(this.handlersOff);
      this.handlersOff = null;
      holdGround(false);
      this.box.classList.remove('dragging');
      if (this.tip) this.tip.style.display = 'none';
      this.drag = null;
    }
  };

  /* ---------- an object, or a whole group, moved (the Move tool) ----------
   * Pressing on what is selected and dragging moves it: a layer's group moves as one, and under the Select tool a
   * marker or a pinned picture is dragged this way too (which is how both have always been dragged - they are what
   * a click picks and a drag moves in one gesture). Everything the drag needs is MB.edit.gesture: the pointer, the
   * map's handlers, Escape, a lost pointer, a second finger, and an undo during the drag.
   *
   * A single marker or text catches what it is dropped near; a line, a shape or a circle dragged whole
   * never does. */
  MB.groupDrag = {
    drag: null,
    init() {
      // capture: before the engine starts panning the map with the same press
      MB.map.getContainer().addEventListener('pointerdown', e => this.down(e), true);
    },

    // What this press would move: a group's objects, or the one selected object, and only while they can be moved.
    targets() {
      const move = MB.tools.current === 'move';
      const gid = MB.selectedGroup && MB.selectedGroup();
      // A group moves as one with the Move tool and with nothing else: under Select a press anywhere on it pans the
      // map, which with a grouped layer filling the view is the only way to look around it.
      if (gid) return move ? Array.from(MB.multi) : [];
      const sel = MB.selected;
      if (!sel || MB.multi.size || MB.isFeatureLocked(sel) || !MB.map.hasLayer(sel)) return [];
      // Under Select a marker and a pinned picture are picked and dragged in one gesture, as both always were.
      // Everything else moves with the Move tool only: a line or a shape is being edited point by point there
      // (js/edit/handles.js), and a text is being written in - the press inside its box is a caret.
      if (!move) {
        const t = sel.mb.type;
        const pinned = t === 'svg' && !sel.setBounds;
        if (MB.tools.current !== 'select' || !(t === 'marker' || pinned)) return [];
      }
      return [sel];
    },

    // Whether the press really landed on this object: an object drawn as HTML answers with its element, one the map
    // draws with its own hit test (js/mapkit/draw.js). Anywhere else the map pans, as it always did.
    on(layer, e, p) {
      const el = layer.getElement && layer.getElement();
      if (el) return !!(e.target && (e.target === el || (el.contains && el.contains(e.target))));
      return !!(layer.containsPoint && layer.containsPoint(p));
    },

    down(e) {
      if (this.drag || !MB.edit.canStart(e) || MB.edit.busy()) return;
      if (MB.tools.current !== 'move' && MB.tools.current !== 'select') return;
      const targets = this.targets();
      if (!targets.length) return;
      const p = pointerPx(e);
      if (!targets.some(l => this.on(l, e, p))) return; // not on it: the map pans (the hit test is on screen, where the press is)
      if (targets.some(l => MB.isFeatureLocked(l))) { MB.toast('The layer is locked'); return; }

      // The drag itself is ground, not screen: how far the pointer has moved is measured on the plane.
      const dr = { start: planeOf(p), snaps: targets.map(snapshot) };
      // A pin is taken by its head, and on standing ground what is behind the head is another hill: there it goes by
      // its foot, as far as the pointer goes on the screen, and the others with it.
      const held = MB.map.hasTerrain && MB.map.hasTerrain() ? targets.find(l => onePoint(l) && this.on(l, e, p)) : null; // (whatever of the group is on the hill behind)
      const foot = held ? screenCp(held.getLatLng()).subtract(p) : MB.kit.point(0, 0);
      const ground = q => planeOf(q.add(foot));
      const one = dr.snaps.length === 1 ? dr.snaps[0] : null;
      // a marker or a text is one point, so it is what the drag can drop onto a catch
      const magnet = one && onePoint(one.layer) ? one : null;
      MB.edit.gesture(e, {
        holds: () => dr.snaps.map(sn => sn.layer), // what an undo or a delete under the drag would take away
        start: () => { this.drag = dr; dr.start = ground(p); },
        move: (q, ev) => {
          const d = ground(q).subtract(dr.start); // q is where the pointer is on screen; the move is of the ground
          dr.snaps.forEach(sn => transform(sn, pt => pt.add(d), 1));
          if (magnet) {
            // the catches are looked for where the object now is on screen, which is where the user sees them
            const r = MB.edit.snap.track(screenOf(magnet.pos.add(d)), { exclude: [magnet.layer], alt: !!(ev && ev.altKey) });
            magnet.layer.setLatLng(r.latlng);
            MB.updateTooltip(magnet.layer);
          }
          MB.scaler.place();
        },
        end: () => {
          this.drag = null;
          MB.snap.hide();
          // a rectangle that was already a little skewed (an import, an older project) is squared up where it lands,
          // so that moving it never leaves it looking like a parallelogram
          dr.snaps.forEach(sn => MB.resquare(sn.layer));
          dr.snaps.forEach(sn => MB.emit('featurechange', sn.layer));
          MB.commit(dr.snaps.length > 1 ? 'move group' : 'move');
        },
        // given up: back where they were. After an undo or a redo there is nothing to put back - the objects the
        // snapshot holds are not the ones on the map any more.
        cancel: why => {
          this.drag = null;
          MB.snap.hide();
          if (why !== 'history') { dr.snaps.forEach(restore); MB.scaler.place(); }
        }
      });
    }
  };
})(window.MB);
