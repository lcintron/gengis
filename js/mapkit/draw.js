/* GenGIS map kit - what is drawn on the map: lines, shapes, rectangles, circles, dots and pictures on the ground.
 *
 * The app makes these as kit objects (js/mapkit/model.js) and never says how they are drawn; this file is the whole
 * of how. It extends Path and ImageOverlay in place, so every module that makes one of them - the user's objects,
 * the data layers, imported files, track logs, the grids, the declination lines, the location ring - draws without a
 * line of its own changing.
 *
 * How it is drawn
 *   Every object becomes one GeoJSON feature in the one source its pane has, and the engine's own fill, line and
 *   circle layers draw them. Color, opacity, width, the sort key inside a layer and the fill pattern are all read off
 *   the feature (data-driven paint), so a style change is new feature properties and not a new layer. A dash is the
 *   one thing that cannot be: the engine takes a dash in line widths, and the app writes its dashes in pixels scaled
 *   by the stroke's own width (MB.dashArrayFor), so the same dash is the same array of widths at every weight - which
 *   is why the dash can be a layer of its own (one per dash, cap and join) instead of a value per object.
 *   A picture on the ground has a source of its own, because the engine draws one from an image and not from points.
 *
 * Draw order, exactly
 *   The panes keep the order they always had (their z-index, read off the pane element): the grids and the data
 *   layers below the user's objects, the live traffic and the location dot above them. Inside a pane the objects are
 *   drawn in list order (MB.drawOrder for the user's own, the order they were added for everything else).
 *
 *   One engine layer draws many objects at once, which is what makes 2,000 of them cheap - but a layer is a layer:
 *   every fill in it is under every line in it. So the objects of a pane are cut into runs, and a run is one fill
 *   layer (plus one for patterned fills), one line layer per dash, and one circle layer, in that order. A run is cut
 *   only where keeping the objects together would really draw one in the wrong order: an object that is filled, over
 *   an object it overlaps that is stroked, cannot share a run with it, because the fill would land under that
 *   stroke. Bounding boxes decide the overlap - an inner edge drawn a pixel wrong is not worth a second layer. Which
 *   run an object is in is a property it carries, and each layer draws the one run it is for, so a pane with sixty
 *   runs is still one source: a source is a grid of tiles of its own, and sixty of them over the same ground is
 *   sixty times the indexing and the memory for the same objects.
 *
 * What is left to the renderer, and why it is here and not above it
 *   - a circle in meters is a ring of points: the engine draws no circle on the ground;
 *   - a picture on the ground is the engine's own image source, placed by its four corners, which is also what turns
 *     it (MB.GroundImage no longer transforms an element of its own);
 *   - the selection glow and the identify highlight are line layers over everything, not a class on an element:
 *     there is no element to put a class on;
 *   - hit testing is geometric and synchronous, done here against the same geometry that was drawn, with the
 *     tolerances the app has always had (half the stroke, the renderer's own tolerance, and a finger's width on a
 *     coarse pointer). It is what gives an object its click, its menu and its hover, and what js/datalayers.js asks
 *     "what is under this pixel".
 *
 * Nothing here assumes a flat map: a place becomes a pixel through the engine's own projection the moment the camera
 * is turned or tilted, and through the kit's own Web Mercator arithmetic while it is not (which is the same pixel,
 * without a call into the engine per vertex).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit;
  const { Path, Polyline, Polygon, CircleMarker, Circle, ImageOverlay, point, latLngBounds, extend } = kit;
  const DEG = Math.PI / 180;
  const isFlat = kit.LineUtil.isFlat;

  /* ---------------------------------------------------------------- a box in pixels
   * The one value type the drawing brings with it: a box on screen, which is what a hit test asks first. */

  function Bounds(a, b) {
    this.min = null;
    this.max = null;
    if (a) this.extend(a);
    if (b) this.extend(b);
  }
  Bounds.prototype = {
    extend(p) {
      p = point(p);
      if (!this.min) { this.min = point(p.x, p.y); this.max = point(p.x, p.y); return this; }
      this.min.x = Math.min(p.x, this.min.x);
      this.min.y = Math.min(p.y, this.min.y);
      this.max.x = Math.max(p.x, this.max.x);
      this.max.y = Math.max(p.y, this.max.y);
      return this;
    },
    // This much further out on every side (the pointer's tolerance).
    pad(px) {
      if (!this.min) return this;
      this.min.x -= px; this.min.y -= px; this.max.x += px; this.max.y += px;
      return this;
    },
    contains(p) {
      if (!this.min) return false;
      p = point(p);
      return p.x >= this.min.x && p.x <= this.max.x && p.y >= this.min.y && p.y <= this.max.y;
    },
    intersects(other) {
      if (!this.min || !other || !other.min) return false;
      return other.max.x >= this.min.x && other.min.x <= this.max.x && other.max.y >= this.min.y && other.min.y <= this.max.y;
    },
    getSize() { return this.min ? this.max.subtract(this.min) : point(0, 0); },
    isValid() { return !!this.min; }
  };

  /* ---------------------------------------------------------------- the dash, in line widths
   * A dash array as the engine takes it: multiples of the stroke's own width. The app's is in pixels and already
   * scaled by the weight, so dividing it back by the weight gives the same array at any weight - two objects with
   * the same dash share a line layer however thick they are. The cap and the join come with it, because they are
   * what makes a dotted line dots (a zero-length dash with a round cap). */

  function dashOf(options) {
    const w = Math.max(0.01, +options.weight || 0);
    const raw = options.dashArray;
    let array = null;
    if (raw) {
      const nums = (Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/))
        .map(Number).filter(n => !isNaN(n));
      if (nums.length) array = nums.map(n => Math.round((n / w) * 1000) / 1000);
    }
    const cap = options.lineCap === 'butt' || options.lineCap === 'square' ? options.lineCap : 'round';
    const join = options.lineJoin === 'bevel' || options.lineJoin === 'miter' ? options.lineJoin : 'round';
    return { array, cap, join, key: (array ? array.join(',') : '-') + '|' + cap + '|' + join };
  }

  /* ---------------------------------------------------------------- geometry as GeoJSON */

  // How many points a circle on the ground is drawn with. At 128 the straight bits are a fifth of a pixel off a true
  // circle of 500 px radius, which is past what any screen shows.
  const CIRCLE_POINTS = 128;

  // A circle of so many meters, as a ring of places. A circle on the ground is an ellipse in the projection, with a
  // middle of its own north of the place it was given (Mercator stretches the top of it more than the bottom), and
  // that ellipse is what the previous library drew. It is worked out in one place for the whole kit
  // (js/mapkit/geo.js, kit.circleShape), so the ring, the box the object answers with and the pixels a click lands
  // in are the same circle and cannot drift apart.
  function circleRing(center, mRadius) {
    const s = kit.circleShape(center, mRadius);
    const ring = [];
    for (let i = 0; i < CIRCLE_POINTS; i++) {
      const a = (i / CIRCLE_POINTS) * 2 * Math.PI;
      const p = kit.unproject(point(s.center.x + s.rx * Math.cos(a), s.center.y + s.ry * Math.sin(a)), s.zoom);
      ring.push([p.lng, p.lat]);
    }
    ring.push(ring[0].slice());
    return ring;
  }

  const coordsOf = list => list.map(ll => [ll.lng, ll.lat]);
  // A ring as GeoJSON wants it: closed, the last point on the first (the model drops that point, a file keeps it).
  function closedRing(list) {
    const ring = coordsOf(list);
    if (ring.length > 2) ring.push(ring[0].slice());
    return ring;
  }

  // What the engine is given for this object, or null when there is nothing to draw.
  function geometryOf(layer) {
    if (layer instanceof Circle) {
      return { type: 'Polygon', coordinates: [circleRing(layer.getLatLng(), layer.getRadius())] };
    }
    if (layer instanceof CircleMarker) {
      const ll = layer.getLatLng();
      return ll ? { type: 'Point', coordinates: [ll.lng, ll.lat] } : null;
    }
    if (layer instanceof Polygon) {
      const latlngs = layer.getLatLngs();
      if (!latlngs.length || !latlngs[0].length) return null;
      const multi = !isFlat(latlngs[0]);
      const coords = multi ? latlngs.map(part => part.map(closedRing)) : [latlngs.map(closedRing)];
      return multi
        ? { type: 'MultiPolygon', coordinates: coords }
        : { type: 'Polygon', coordinates: coords[0] };
    }
    if (layer instanceof Polyline) {
      const latlngs = layer.getLatLngs();
      if (!latlngs.length) return null;
      if (isFlat(latlngs)) return latlngs.length < 2 ? null : { type: 'LineString', coordinates: coordsOf(latlngs) };
      const parts = latlngs.filter(p => p.length > 1).map(coordsOf);
      return parts.length ? { type: 'MultiLineString', coordinates: parts } : null;
    }
    return null;
  }

  /* ---------------------------------------------------------------- what an object is, remembered
   * Turning an object into GeoJSON and asking it for its box of ground is most of the work in a frame, and a look
   * at what is under the pointer asks every object on the map for its box. Both are kept on the object and thrown
   * away the moment it changes: redraw() is the one place anything about an object changes - every setter the model
   * has ends there - so one number says whether what is remembered still stands. */

  function cacheOf(layer) {
    const ver = layer._drawVer || 0;
    let c = layer._drawCache;
    if (!c || c.ver !== ver) c = layer._drawCache = { ver };
    return c;
  }
  function geometryFor(layer) {
    const c = cacheOf(layer);
    if (!('g' in c)) c.g = geometryOf(layer);
    return c.g;
  }
  // The box of ground the object covers, [west, south, east, north], or null where it covers none.
  function boxOf(layer) {
    const c = cacheOf(layer);
    if (!('box' in c)) {
      const b = layer.getBounds && layer.getBounds();
      c.box = b && b.isValid() ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null;
    }
    // A dot of a fixed size in pixels covers no ground of its own and has no box to ask for. Its place is its box -
    // a point, which shares the ground of whatever contains it - widened by what its radius covers at the zoom the
    // map is looking at now. Without a box it shared a run with everything, and a shape drawn over a dot came out
    // underneath it. Worked out afresh each time rather than kept with the object: a zoom changes it and changes
    // nothing about the object, so there would be nothing to say the kept one had gone stale.
    if (!c.box && layer.getLatLng && layer.getLatLng()) {
      const ll = layer.getLatLng(), map = layer._map, r = num(layer.options.radius, 0);
      let dLng = 0, dLat = 0;
      if (map && r > 0) {
        dLng = r * 360 / kit.scale(map.getZoom());    // degrees of longitude in one pixel of the world, times the radius
        dLat = dLng * Math.cos(ll.lat * DEG);
      }
      return [ll.lng - dLng, ll.lat - dLat, ll.lng + dLng, ll.lat + dLat];
    }
    return c.box;
  }

  /* ---------------------------------------------------------------- the paint, as feature properties
   * Everything the engine's layers read off a feature. The short names keep the source small: thousands of features
   * are re-encoded whenever one of them changes. */

  const num = (v, fallback) => { const n = +v; return isNaN(n) ? fallback : n; };

  function propsOf(layer, index) {
    const o = layer.options;
    const dash = dashOf(o);
    const stroke = o.stroke !== false && num(o.weight, 3) > 0;
    const dot = layer instanceof CircleMarker && !(layer instanceof Circle);
    const fill = !!o.fill;
    const pattern = fill && o.fillPattern && o.fillPattern !== 'solid' ? String(o.fillPattern) : '';
    return {
      i: index,                                   // where it is in the order: the sort key inside a layer
      k: dot ? 'dot' : 'path',
      st: stroke ? 1 : 0,
      fl: fill ? 1 : 0,
      c: String(o.color || '#3388ff'),
      o: num(o.opacity, 1),
      w: num(o.weight, 3),
      fc: String(o.fillColor || o.color || '#3388ff'),
      fo: num(o.fillOpacity, 0.2),
      r: num(o.radius, 10),
      dk: dash.key,
      // How far the stroke is drawn beside the line rather than on it, in px: positive to the right of the way the
      // line runs, as the engine measures it. The app's chart band symbols are drawn with it (js/datalayers.js);
      // everything else leaves it at 0, and a run in which every object does costs nothing for it.
      lo: num(o.lineOffset, 0),
      fp: pattern,
      pat: pattern ? 1 : 0
    };
  }

  /* ---------------------------------------------------------------- the runs
   * Which objects of a pane can share a set of layers. Pure arithmetic over boxes and the heights an object draws
   * at, so it can be read and tested without a map (tests/mapkitdraw.test.js).
   *
   * The heights are the run's own layers, in the order they are built: the solid fill, then the patterned fill,
   * then a line layer per dash (in the order the dashes first appear in the run), then the dots. Which height a
   * dash gets therefore belongs to the run and not to the object - two lines of different dashes are in different
   * layers, and the one whose dash appeared later is drawn over the other whatever the draw order says. That is
   * what a cut has to know, and getting it wrong drew a long-dashed line over a solid one above it. */

  // The pane the user's own objects are drawn in: a marker in a pane below this is drawn by the engine.
  const OVER_SHAPES = 400;
  // A longitude in the one copy of the world a place is written in, so the same label in two copies is sent once.
  const wrapLng = lng => { const x = (lng + 180) % 360; return (x < 0 ? x + 360 : x) - 180; };

  const SLOT_FILL = 0, SLOT_PATTERN = 1, SLOT_LINE = 2, SLOT_DOT = 1e6;

  // What an object draws: a fill (plain or patterned), a stroke of some dash, a dot. This is the whole of what the
  // cut and the layers of a run are decided by.
  function drawParts(layer) {
    const o = layer.options;
    if (layer instanceof CircleMarker && !(layer instanceof Circle)) return { fill: null, dash: null, dot: true };
    const stroke = o.stroke !== false && num(o.weight, 3) > 0;
    const pattern = !!(o.fill && o.fillPattern && o.fillPattern !== 'solid');
    return { fill: o.fill ? (pattern ? 'pattern' : 'solid') : null, dash: stroke ? dashOf(o).key : null, dot: false };
  }

  // The lowest and the highest layer of this run that the object draws in. A dash the run has not met yet would be
  // given a layer of its own at the top of its lines, which is where it is counted.
  function slotsOf(parts, keys) {
    let lo = Infinity, hi = -Infinity;
    const take = s => { if (s < lo) lo = s; if (s > hi) hi = s; };
    if (parts.fill) take(parts.fill === 'pattern' ? SLOT_PATTERN : SLOT_FILL);
    if (parts.dash !== null) {
      const at = keys.indexOf(parts.dash);
      take(SLOT_LINE + (at < 0 ? keys.length : at));
    }
    if (parts.dot) take(SLOT_DOT);
    return [lo, hi];
  }

  /* Whether two boxes of ground share any ground. Boxes that only touch - along an edge, at a corner - share no
   * area, so nothing in one of them can be drawn over anything in the other: a map of parcels, thousands of shapes
   * laid against one another with every box touching its neighbours', needs no cut at all. Taking a touch for an
   * overlap cut a run at every parcel, ran the cap out at once, and left one run holding everything anyway - after
   * a scan per object to get there.
   * A straight line's box is flat (no height, or no width), and a flat box has no area to share: it shares all the
   * ground it has with whatever it meets, so for one of those meeting is enough. */
  const boxesOverlap = (a, b) => {
    if (a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]) return false;   // nothing in common at all
    if (a[2] > b[0] && a[0] < b[2] && a[3] > b[1] && a[1] < b[3]) return true;    // ground in common
    return a[0] === a[2] || a[1] === a[3] || b[0] === b[2] || b[1] === b[3];      // touching, and one of them flat
  };
  const growBox = (box, b) => {
    if (!box) return b.slice();
    box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]);
    box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]);
    return box;
  };

  // A run never grows past this many objects, and a pane never past this many runs: both are there so that a pane
  // full of objects that all overlap cannot turn into a layer per object (which the engine would not survive) or
  // into a scan per object (which the processor would not). Past the run cap an object joins the last run, where the
  // sort keys still keep fill under fill and line under line and only a fill over a stroke can come out wrong.
  // The run cap is what a layer costs per frame: measured here with a drawing of 10,000 objects that all overlap,
  // 150 runs (696 layers) panned at 36 ms a frame and 64 runs (283 layers) at 23 ms, and 2,000 objects pan at the
  // screen's own rate either way.
  // The cap on a run's size is what keeps the scan above bounded, so it is never given up: a run holds RUN_MAX and
  // then a new one is cut whatever the cap on runs says. A pane can therefore end up with a few more runs than
  // RUNS_MAX, which is cheaper than a scan of every object against every other.
  const RUN_MAX = 512;
  const RUNS_MAX = 64;

  // items: [{ box: [w, s, e, n], parts, solo }] in draw order, bottom first. Answers one run per entry:
  // { items, keys } - what is in it, and the dashes its line layers are for, in the order those layers are built.
  // Drawing each run's layers in that order draws every object in the order asked for (apart from what the two caps
  // above give up, and only where objects overlap).
  function planRuns(items) {
    const runs = [];
    let cur = null;
    const start = () => { cur = { items: [], keys: [], top: -Infinity, union: null }; runs.push(cur); };
    for (const item of items) {
      // A picture on the ground is a source of its own, so it always ends the run it meets and starts the next one.
      if (item.solo) { runs.push({ items: [item], keys: [], top: -Infinity, union: null }); cur = null; continue; }
      const parts = item.parts;
      const full = !!cur && cur.items.length >= RUN_MAX;
      let cut = !cur || full;
      if (!cut) {
        const slots = slotsOf(parts, cur.keys);
        if (item.box && slots[0] < cur.top && cur.union && boxesOverlap(item.box, cur.union)) {
          // Something in the run draws above this object would, and their boxes share some ground: only then is it
          // worth asking which of them it is. The two tests above answer "no" for a pane of grid lines, or of
          // shapes laid side by side, without a scan at all - which is the usual answer.
          for (const other of cur.items) {
            if (other.box && other.top > slots[0] && boxesOverlap(item.box, other.box)) { cut = true; break; }
          }
        }
      }
      // Past the cap on runs an object joins the last one rather than make a layer of its own: the sort keys still
      // keep fill under fill and line under line, and only a fill over a stroke it overlaps comes out wrong. A run
      // that is already full is never joined even so: the run cap is what keeps the scan above bounded, and giving
      // it up would make a pane of many thousands a scan per object.
      if (cut && cur && !full && runs.length >= RUNS_MAX) cut = false;
      if (cut) start();
      // Worked out against the run it really joins, which is the one that now exists.
      const slots = slotsOf(parts, cur.keys);
      if (parts.dash !== null && cur.keys.indexOf(parts.dash) < 0) cur.keys.push(parts.dash);
      item.top = slots[1];
      cur.items.push(item);
      if (slots[1] > cur.top) cur.top = slots[1];
      if (item.box) cur.union = growBox(cur.union, item.box);
    }
    return runs.map(r => ({ items: r.items, keys: r.keys }));
  }

  /* ---------------------------------------------------------------- fill patterns
   * The hatches and dots a shape can be filled with (js/fillpatterns.js names them). Each is an 8 px tile in the
   * shape's own fill color, registered with the engine once and drawn at a fixed size on screen, as it always was. */

  const patternId = (pattern, color) => 'mb-pat-' + pattern + '-' + String(color || '').toLowerCase().replace(/[^0-9a-z]/g, '');

  // Make sure the engine holds the tile for this pattern and color, and answer what it is called there. The tile
  // itself is the app's (js/fillpatterns.js); this only draws it at the screen's own density and hands it over.
  function ensurePattern(gl, pattern, color) {
    const id = patternId(pattern, color);
    if (!gl.addImage || !gl.hasImage || gl.hasImage(id)) return id;
    if (typeof document === 'undefined' || !MB.fillPattern) return id;
    const px = MB.fillPattern.TILE || 8;
    const scale = Math.max(1, Math.min(4, Math.round(window.devicePixelRatio || 1)));
    const canvas = document.createElement('canvas');
    canvas.width = px * scale; canvas.height = px * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return id;
    ctx.scale(scale, scale);
    MB.fillPattern.tile(pattern, color, ctx);
    try { gl.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }); }
    catch (e) { /* another run of the same frame put it there first */ }
    return id;
  }

  /* ---------------------------------------------------------------- places and pixels
   * One place to turn a place into a pixel on screen. Flat and north-up that is the kit's own projection, which is
   * the pixel the engine draws at and costs nothing per vertex; turned or tilted it is the engine's own. */

  // `shift` is a whole world of longitude: the same ground in the copy east or west of this one, which is how an
  // object near the antimeridian is asked for where the view really draws it (see copyShifts).
  function screenOf(map, ll, look, shift) {
    if (shift) return screenOfLngLat(map, [ll.lng + shift, ll.lat], look);
    if (look && look.flat) return kit.project(ll, look.zoom)._round()._subtract(look.origin);
    if (map.getBearing() || map.getPitch()) {
      const p = map.engine().project([ll.lng, ll.lat]);
      return point(p.x, p.y);
    }
    return map.latLngToContainerPoint(ll);
  }
  // The same, for a place written the way GeoJSON writes one.
  function screenOfLngLat(map, c, look, shift) {
    if (shift) c = [c[0] + shift, c[1]];
    if (look && look.flat) return kit.project([c[1], c[0]], look.zoom)._round()._subtract(look.origin);
    if (map.getBearing() || map.getPitch()) {
      const p = map.engine().project(c);
      return point(p.x, p.y);
    }
    return map.latLngToContainerPoint([c[1], c[0]]);
  }

  /* What one look over a pane needs to know, worked out once for the whole look instead of once per object: where
   * the view's top-left corner is in the pixels of the world, and where the copies of the world fall. Flat and
   * north-up that is all a place needs to become a pixel, and it is the same arithmetic the map itself does
   * (js/mapkit/map.js, latLngToContainerPoint) - the same answer, without asking the map for its origin, its size
   * and its zoom again for every object. A turned or tilted camera has no such shortcut: there the look carries
   * nothing and every place goes through the engine, exactly as before. */
  function lookAt(map) {
    const touch = kit.Browser.touch ? TOUCH_PAD : 0;
    if (map.getBearing() || map.getPitch()) return { flat: false, copies: ONE_COPY, shifts: copyShifts(map), touch };
    return { flat: true, zoom: map.getZoom(), origin: map.getPixelOrigin(), copies: worldCopies(map), shifts: NO_SHIFTS, touch };
  }
  const copiesOf = (map, look) => (look ? look.copies : worldCopies(map));

  /* Which copies of the world an object has to be asked for again in, as whole worlds of longitude.
   *
   * None at all unless the camera has been turned or tilted and the view really runs past the antimeridian - the
   * only time the same ground is on screen twice and a copy is not a sideways shift of the picture. A view that
   * shows ground east of the line draws an object just west of it a whole world further east as well (+360), and
   * the other way round at the other end. Worked out once for a press or a hover (lookAt), never per object.
   */
  const NO_SHIFTS = [];
  function copyShifts(map) {
    if (!(map.getBearing() || map.getPitch())) return NO_SHIFTS;
    const b = map.getBounds();
    if (!b || !b.isValid()) return NO_SHIFTS;
    const out = [];
    for (let k = 1; k <= 2; k++) {
      if (b.getEast() > 180 * (2 * k - 1)) out.push(360 * k);
      if (b.getWest() < -180 * (2 * k - 1)) out.push(-360 * k);
    }
    return out.length ? out : NO_SHIFTS;
  }
  const shiftsOf = (map, look) => (look ? (look.shifts || NO_SHIFTS) : copyShifts(map));

  /* The world repeats across the screen: the map draws a copy of it every so many pixels (renderWorldCopies), so a
   * line a little west of the antimeridian is also drawn a whole world to the east of where its longitude puts it,
   * and a view at longitude 179.99 shows it on the right of the screen while its one projected position is far off
   * to the left. Everything drawn is therefore hit-tested once per copy the view can show - by moving the pointer
   * by whole worlds, not the object: a shift is one subtraction, and projecting an object again is one per vertex.
   * Only while the camera is flat and north-up, which is the only time a copy is a plain sideways shift. */
  function worldCopies(map) {
    if (map.getBearing() || map.getPitch()) return ONE_COPY;
    const world = kit.scale(map.getZoom());
    if (!(world > 0)) return ONE_COPY;
    const n = Math.ceil(map.getSize().x / world) + 1;
    const out = [];
    for (let k = -n; k <= n; k++) out.push(k * world);
    return out;
  }
  const ONE_COPY = [0];

  /* ---------------------------------------------------------------- hit testing */

  // A finger covers more than a mouse pointer: on a coarse pointer everything is hit from a little further away, as
  // the app's own snapping tolerances already allow for.
  const TOUCH_PAD = 6;

  /* What an object of a pane is drawn with, as the app has always handed it over: one of these is made per pane and
   * given to every object in it (js/datalayers.js, js/tracklogs.js, js/grids.js, js/mgrs.js, js/declination.js).
   * The engine draws the objects itself, so it draws nothing and holds nothing - it carries the options the hit test
   * below reads, which is the click tolerance that pane wants. (The name is the previous library's, like every other
   * L.* the app still calls; it is renamed with them.) */
  const inert = function () { return this; };
  kit.canvas = options => ({ options: options || {}, addTo: inert, remove: inert, on: inert, off: inert, once: inert });

  // How far from an object's own ink a pixel still counts as on it: half the stroke, whatever tolerance the object's
  // renderer was made with (js/datalayers.js asks for 3, js/tracklogs.js for 6), and a finger's width.
  // Whether the pointer is a coarse one is the page's answer, and asking for it is a style query: in a look it is
  // asked once (lookAt) rather than once for every object looked at.
  function clickPad(layer, look) {
    const o = layer.options;
    const r = o.renderer && o.renderer.options;
    const half = o.stroke === false ? 0 : num(o.weight, 3) / 2;
    return half + ((r && num(r.tolerance, 0)) || 0) + (look ? look.touch : (kit.Browser.touch ? TOUCH_PAD : 0));
  }

  // Every ring and every line of the object, in pixels on screen - from the very geometry the engine was given, so
  // that what a click is tested against and what is drawn can never be two different shapes.
  function partsOf(layer, map, look, shift) {
    const g = geometryFor(layer);
    const out = [];
    if (!g) return out;
    const push = coords => { const part = []; for (const c of coords) part.push(screenOfLngLat(map, c, look, shift)); if (part.length) out.push(part); };
    if (g.type === 'Polygon') g.coordinates.forEach(push);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(rings => rings.forEach(push));
    else if (g.type === 'LineString') push(g.coordinates);
    else if (g.type === 'MultiLineString') g.coordinates.forEach(push);
    return out;
  }

  // How far p is from the segment a-b, squared.
  function sqToSegment(p, a, b) {
    let x = a.x, y = a.y, dx = b.x - x, dy = b.y - y;
    const dot = dx * dx + dy * dy;
    if (dot > 0) {
      const t = ((p.x - x) * dx + (p.y - y) * dy) / dot;
      if (t > 1) { x = b.x; y = b.y; }
      else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p.x - x; dy = p.y - y;
    return dx * dx + dy * dy;
  }

  // Whether the pixel is inside the rings, by the even-odd rule the shapes are filled with.
  function insideParts(parts, p) {
    let into = false;
    for (const part of parts) {
      for (let i = 0, j = part.length - 1; i < part.length; j = i++) {
        const a = part[i], b = part[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) into = !into;
      }
    }
    return into;
  }

  // The four corners of a picture on the ground, in pixels: the box it covers, turned by whatever angle it holds.
  function imageCorners(layer, map, shift) {
    const places = groundCorners(layer);
    return places ? places.map(ll => screenOf(map, ll, null, shift)) : null;
  }

  const hitTest = {
    // The box the object covers on screen, as wide as the pointer's tolerance makes it. Null: nothing to hit.
    // All four corners of its box of ground go through the projection, not two: turn the camera and the box's
    // north-west corner is no longer the top left of anything.
    box(layer, look, shift) {
      const map = layer._map;
      if (!map) return null;
      // A marker the engine draws: the box the element would have had, around the place the marker is at.
      if (layer._sunk) {
        const b = layer._drawBox;
        if (!b) return null;
        const p = screenOf(map, layer.getLatLng(), look, shift);
        return new Bounds(point(p.x + b[0], p.y + b[1]), point(p.x + b[0] + b[2], p.y + b[1] + b[3]))
          .pad(look ? look.touch : (kit.Browser.touch ? TOUCH_PAD : 0));
      }
      if (layer instanceof CircleMarker && !(layer instanceof Circle)) {
        const p = screenOf(map, layer.getLatLng(), look, shift);
        return new Bounds(p, p).pad(num(layer.options.radius, 10) + clickPad(layer, look));
      }
      if (layer instanceof ImageOverlay) {
        const corners = imageCorners(layer, map, shift);
        if (!corners) return null;
        const b = new Bounds();
        for (const c of corners) b.extend(c);
        return b.pad(clickPad(layer, look));
      }
      const box = boxOf(layer);
      if (!box) return null;
      const b = new Bounds();
      b.extend(screenOfLngLat(map, [box[0], box[3]], look, shift));
      b.extend(screenOfLngLat(map, [box[2], box[3]], look, shift));
      b.extend(screenOfLngLat(map, [box[2], box[1]], look, shift));
      b.extend(screenOfLngLat(map, [box[0], box[1]], look, shift));
      return b.pad(clickPad(layer, look));
    },

    /* Whether the pixel lands on the object as it is drawn now - in any of the copies of the world the view shows.
     *
     * Flat, a copy is a sideways shift of the whole picture, so the pointer is moved by whole worlds and the object
     * is projected once (_hitAt). Turned or tilted it is no shift at all - a perspective takes two points a few
     * pixels apart in one copy and puts them a screen apart in the next - so the object itself is asked for again,
     * a whole world east or west, which is what the engine really draws there. That costs a projection per object,
     * and is only done where the view runs past the antimeridian at all (look.shifts).
     */
    at(layer, p, look) {
      const map = layer._map;
      if (!map) return false;
      const here = point(p);
      if (this._hitAt(layer, map, here, look, 0)) return true;
      for (const shift of shiftsOf(map, look)) if (this._hitAt(layer, map, here, look, shift)) return true;
      return false;
    },
    _hitAt(layer, map, here, look, shift) {
      // A marker the engine draws is its own box: there is nothing finer to ask, as there was nothing finer than
      // an element.
      if (layer._sunk) {
        const box = this.box(layer, look, shift);
        if (!box) return false;
        for (const dx of copiesOf(map, look)) {
          const q = dx ? point(here.x - dx, here.y) : here;
          if (box.contains(q)) return true;
        }
        return false;
      }
      // A dot is a circle on screen wherever the view is: one projection answers both its box and its ink, and the
      // box is two comparisons rather than an object. A pane of thousands of them is looked over this way.
      if (layer instanceof CircleMarker && !(layer instanceof Circle)) {
        const c = screenOf(map, layer.getLatLng(), look, shift);
        const r = num(layer.options.radius, 10) + clickPad(layer, look);
        for (const dx of copiesOf(map, look)) {
          const ex = here.x - dx - c.x, ey = here.y - c.y;
          if (ex < -r || ex > r || ey < -r || ey > r) continue;
          if (ex * ex + ey * ey <= r * r) return true;
        }
        return false;
      }
      const box = this.box(layer, look, shift);
      if (!box) return false;
      for (const dx of copiesOf(map, look)) {
        const q = dx ? point(here.x - dx, here.y) : here;
        if (box.contains(q) && this._on(layer, map, q, look, shift)) return true;
      }
      return false;
    },

    // Inside the filled area of a shape, whatever its fill: what js/datalayers.js asks of a tiled dataset, where a
    // tap near an edge must not also count as the neighbouring area's.
    inside(layer, p, look) {
      const map = layer._map;
      if (!map) return false;
      const here = point(p);
      for (const shift of [0].concat(shiftsOf(map, look))) {
        const box = this.box(layer, look, shift);
        if (!box) continue;
        for (const dx of copiesOf(map, look)) {
          const q = dx ? point(here.x - dx, here.y) : here;
          if (box.contains(q) && insideParts(partsOf(layer, map, look, shift), q)) return true;
        }
      }
      return false;
    },

    // The pixel against the object's own ink, with the copies of the world already taken out of the question.
    _on(layer, map, p, look, shift) {
      if (layer._sunk) { const box = this.box(layer, look, shift); return !!box && box.contains(p); }
      if (layer instanceof CircleMarker && !(layer instanceof Circle)) {
        return screenOf(map, layer.getLatLng(), look, shift).distanceTo(p) <= num(layer.options.radius, 10) + clickPad(layer, look);
      }
      if (layer instanceof ImageOverlay) return insideParts([imageCorners(layer, map, shift)], p);
      const parts = partsOf(layer, map, look, shift);
      if (!parts.length) return false;
      // A filled shape is hit anywhere inside it; an unfilled one, and a line, only near their own ink. (A ring
      // comes back closed, so walking its points walks its closing side too.)
      if (layer.options.fill && insideParts(parts, p)) return true;
      if (layer.options.stroke === false) return false;
      const pad = clickPad(layer, look), sq = pad * pad;
      for (const part of parts) {
        for (let i = 1; i < part.length; i++) if (sqToSegment(p, part[i - 1], part[i]) <= sq) return true;
      }
      return false;
    }
  };

  /* ---------------------------------------------------------------- a picture on the ground
   * The engine is handed an address of ours rather than the picture's own, and this answers it with a picture it
   * has loaded and drawn itself. Two reasons, the same two the base map has (js/mapkit/basemap.js):
   *   - an <img> is what the previous library drew too, and it is far more forgiving than the engine's own path
   *     (which decodes the bytes with createImageBitmap, and refuses files a browser will happily show). Drawing
   *     that <img> onto a canvas settles what the texture holds, whatever the file was like: a project whose
   *     picture showed before must show now;
   *   - the address the engine holds, logs and reports in an error is a number, and a picture of the user's is a
   *     whole file written into its address. */

  const IMG_SCHEME = 'gengisimg';
  let imgGen = 0;
  const imgOf = new Map();          // "<size>|<the picture's own address>" -> the address the engine is given
  const imgWants = new Map();       // that address -> { url, size }
  let imgRegistered = false;

  /* The sizes a drawing is rasterized at: whole doublings, so a zoom has to halve or double what is on screen
   * before the picture is made again, and a pan never asks for anything new. Never smaller than a thumbnail, and
   * never larger than a texture every device takes. */
  const PICTURE_MIN = 64, PICTURE_MAX = 2048;
  function pictureStep(px) {
    if (!(px > 0)) return PICTURE_MIN;
    const n = Math.pow(2, Math.ceil(Math.log(px) / Math.LN2));
    return Math.max(PICTURE_MIN, Math.min(PICTURE_MAX, n));
  }
  // A drawing has no size of its own worth keeping; a photograph's own pixels are the sharpest it has.
  const isDrawing = url => /^data:image\/svg\+xml/i.test(url) || /\.svgz?(\?|#|$)/i.test(url);

  /* The picture the engine is given: the loaded <img> drawn once onto a canvas, so that what becomes a texture is
   * plain pixels and not a file the graphics driver has to make sense of.
   * A drawing is drawn at the size it is shown at on the map rather than at the size it was written with - an SVG
   * of a 24 px badge laid 400 px wide on the ground was a blur, because the engine took the 24 px it says it is and
   * blew that up. A photograph keeps its own pixels. A browser that cannot do either is handed the element itself,
   * which is what the previous library drew. */
  function rasterize(img, want) {
    let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (want.size) {                     // a drawing: at the size it is shown at, whatever size it says it is
      const aspect = (w && h) ? w / h : 1;
      if (aspect >= 1) { w = want.size; h = Math.max(1, Math.round(want.size / aspect)); }
      else { h = want.size; w = Math.max(1, Math.round(want.size * aspect)); }
    }
    if (!w || !h || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return Promise.resolve(img);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      return createImageBitmap(canvas).catch(() => img);
    } catch (e) { return Promise.resolve(img); }
  }

  function imageAddress(url, px) {
    if (!url) return null;
    // Only a drawing is rasterized at the size it is shown at, so only a drawing's address names one: a photograph
    // is its own pixels, and naming a size in its address had every zoom doubling fetch and decode it again.
    const size = isDrawing(url) ? pictureStep(px) : 0;
    const key = size + '|' + url;
    let address = imgOf.get(key);
    if (!address) {
      address = IMG_SCHEME + '://' + (++imgGen) + '/' + size;
      imgOf.set(key, address);
      imgWants.set(address, { url, size, key });
    }
    if (!imgRegistered && window.maplibregl) {
      window.maplibregl.addProtocol(IMG_SCHEME, (params, abort) => {
        const want = imgWants.get(params.url);
        if (!want) return Promise.reject(new Error('picture not available'));
        return new Promise((resolve, reject) => {
          const img = new Image();
          // a picture fetched from somewhere else is read for an export, so it is asked for with CORS; a picture
          // written into its own address (every one the app stores) needs none and must not be refused one
          if (!/^data:/i.test(want.url)) img.crossOrigin = 'anonymous';
          img.onload = () => rasterize(img, want).then(data => resolve({ data }));
          img.onerror = () => reject(new Error('picture not loaded')); // never the address: a whole file can be in it
          if (abort && abort.signal) abort.signal.addEventListener('abort', () => { img.src = ''; reject(new Error('picture canceled')); });
          img.src = want.url;
        });
      });
      imgRegistered = true;
    }
    return address;
  }

  // Only the pictures on the map now are kept. A picture is often a whole file written into its own address, and a
  // project opened, changed and closed would otherwise leave every one it ever held in memory for the session.
  function keepPictures(live) {
    for (const address of Array.from(imgWants.keys())) {
      if (live.has(address)) continue;
      imgOf.delete(imgWants.get(address).key);
      imgWants.delete(address);
    }
  }

  // Its four corners as places: the box it covers, turned about the middle by the angle the object holds. The turn
  // is done in the projection, which is where the previous library turned the element on screen.
  function groundCorners(layer) {
    const b = layer.getBounds();
    if (!b || !b.isValid()) return null;
    const corners = [b.getNorthWest(), b.getNorthEast(), b.getSouthEast(), b.getSouthWest()];
    const angle = layer.drawAngle ? layer.drawAngle() : 0;
    if (!angle) return corners;
    const mid = kit.mercator(b.getCenter());
    const a = -angle * DEG; // screen y runs down, so a clockwise turn on screen is anticlockwise in the projection
    const cos = Math.cos(a), sin = Math.sin(a);
    return corners.map(ll => {
      const m = kit.mercator(ll), dx = m.x - mid.x, dy = m.y - mid.y;
      return kit.unmercator(point(mid.x + dx * cos - dy * sin, mid.y + dx * sin + dy * cos));
    });
  }

  /* ---------------------------------------------------------------- the renderer */

  const HL_SRC = 'mb-draw-hl';
  const HL_LAYER = 'mb-draw-hl';
  const HL_DASH_LAYER = 'mb-draw-hl-dash';
  const HL_DOT_LAYER = 'mb-draw-hl-dot';
  const SELECT_COLOR = '#1db3a9';
  const IDENT_COLOR = '#ffd166';

  /* What a source of objects is made with. Three choices, each of them visible on screen:
   *   - tolerance 0: a line's own points, never thinned. The app decides what a line is made of (js/ink.js thins a
   *     stroke itself, and saves what it thinned), and an object must be drawn where it says it is;
   *   - a buffer around each tile: without one, a shape is cut off at the tile's edge and the cut is drawn - a
   *     stroke down the middle of the shape, and the fill pattern starting afresh on the other side of it;
   *   - indexed down to zoom 20 (the app's 21), so that a point is never rounded to something a screen could show:
   *     past that, a tile's own grid is finer than a pixel. */
  const SOURCE_OPTIONS = data => ({ type: 'geojson', data, tolerance: 0, buffer: 128, maxzoom: 20 });

  function Renderer(map) {
    this.map = map;
    this.gl = map.engine();
    this.panes = new Map();        // pane name -> { objs: [], sorted: null, runs: [], sig: '' }
    this.order = null;             // the ranking the app asks for (MB.drawOrder), by the objects' own stamps
    this.dirty = new Set();        // the panes to look at on the next frame
    this.frame = 0;
    this.hover = null;
    this.opacity = new Map();     // how see-through each pane is drawn (setPaneOpacity)
    this.hoverFrame = 0;
    this.pointerAt = null;         // the last pointer event, for working the hover out again after a move
    this.hlDirty = false;
    this.hlUp = false;
    this.built = false;
    map.whenStyleReady(() => { this.built = true; this.flush(); });
    map.onPointer((type, e) => this._pointer(type, e));
    // The map arriving somewhere moves what is under the pointer without the pointer moving: whatever was hovered
    // is let go of properly, and what is under it now is worked out again. A zoom also changes how large a picture
    // on the ground is drawn, which is the size it is rasterized at.
    map.on('moveend', () => {
      this._checkPictures();
      if (this.hover) this._setHover(null, this.pointerAt || {});
      if (this.pointerAt) this._hoverSoon();
    });
  }

  Renderer.prototype = {

    /* ----- what is on the map ----- */

    add(layer) {
      const name = layer.options.pane || 'overlayPane';
      let pane = this.panes.get(name);
      if (!pane) this.panes.set(name, pane = { name, objs: [], sorted: null, runs: [], images: new Set(), sig: '', z: this._paneZ(name) });
      if (pane.objs.indexOf(layer) < 0) pane.objs.push(layer);
      layer._drawPane = name;
      pane.sorted = null;
      // A glow asked for while the object was off the map is drawn now that it is on one.
      if (layer._drawHl) this.hlDirty = true;
      this.touch(name);
    },
    drop(layer) {
      const pane = this.panes.get(layer._drawPane || layer.options.pane || 'overlayPane');
      if (!pane) return;
      const i = pane.objs.indexOf(layer);
      if (i >= 0) pane.objs.splice(i, 1);
      pane.sorted = null;
      // The object the pointer was over is going: it is let go of properly, so the hand cursor goes with it.
      if (this.hover === layer) this._setHover(null, this.pointerAt || {});
      if (layer._drawHl) { layer._drawHl = null; this.hlDirty = true; }
      this.touch(pane.name);
    },
    // An object's geometry or style has changed: its pane is rebuilt on the next frame, once, however many objects
    // changed in between.
    touch(name) {
      this.dirty.add(name);
      this._schedule();
    },

    // The order the app wants its own objects drawn in (js/store.js: MB.drawOrder, bottom-most first). Only a pane
    // whose objects really come out in a different order is drawn again: this is called after every add, delete,
    // undo and redo, and re-sending a data layer's thousands of features because a line was deleted is a frame lost.
    setOrder(list) {
      const rank = new Map();
      for (let i = 0; i < list.length; i++) rank.set(kit.stamp(list[i]), i);
      this.order = rank;
      for (const pane of this.panes.values()) {
        // A pane holding nothing the app named keeps the order its objects were added in, whatever the ranking
        // says, so it is not sorted and not drawn again: this runs after every add, delete, undo and redo.
        let named = false;
        for (const l of pane.objs) if (rank.has(kit.stamp(l))) { named = true; break; }
        if (!named) continue;
        const was = pane.sorted;
        pane.sorted = null;
        const now = this._sortedOf(pane);
        if (!was || was.length !== now.length || now.some((l, i) => l !== was[i])) this.touch(pane.name);
      }
    },
    // One object to the top or the bottom of its pane (js/datalayers.js lifts a highlighted feature).
    bring(layer, toFront) {
      const pane = this.panes.get(layer._drawPane || layer.options.pane || 'overlayPane');
      if (!pane) return;
      const i = pane.objs.indexOf(layer);
      if (i < 0) return;
      pane.objs.splice(i, 1);
      if (toFront) pane.objs.push(layer); else pane.objs.unshift(layer);
      pane.sorted = null;
      this.touch(pane.name);
    },

    _schedule() {
      if (this.frame || !this.built) return;
      const run = () => { this.frame = 0; this.flush(); };
      this.frame = window.requestAnimationFrame ? window.requestAnimationFrame(run) : setTimeout(run, 16);
    },

    /* ----- the frame ----- */

    /* The frame. What is to be drawn is taken off the list before any of it is drawn, and each pane is drawn inside
     * its own guard: a pane the map cannot draw - a bug here, an object the engine refuses - loses that pane and
     * nothing else. Left on the list it would be tried again on every frame for ever, and every pane behind it in
     * the list would never be drawn at all, so a map that met one bad object would stop drawing altogether. */
    flush() {
      if (!this.built) return;
      if (this.frame && window.cancelAnimationFrame) { window.cancelAnimationFrame(this.frame); this.frame = 0; }
      const todo = Array.from(this.dirty);
      this.dirty.clear();
      for (const name of todo) {
        try { this._applyPane(name); } catch (e) { this._couldNotDraw(name, e); }
      }
      if (this.hlDirty) {
        this.hlDirty = false;
        try { this._applyHighlight(); } catch (e) { this._couldNotDraw('the selection glow', e); }
      }
      if (todo.length) this._forgetUnusedPictures();
    },

    // Said once for each thing that could not be drawn, where a developer sees it: a map that goes on working while
    // one pane is missing must still say that something is missing, and must not say it sixty times a second.
    _couldNotDraw(what, e) {
      this.failed = this.failed || new Set();
      if (this.failed.has(what)) return;
      this.failed.add(what);
      if (typeof console !== 'undefined' && console.warn) console.warn('GenGIS: the map could not draw ' + what, e);
    },

    // Every picture address the engine may still ask about: those of the pictures on the map now.
    _forgetUnusedPictures() {
      const live = new Set();
      for (const pane of this.panes.values()) {
        for (const run of pane.runs) if (run.kind === 'image' && run.url) live.add(run.url);
      }
      keepPictures(live);
    },

    // A zoom has changed how large a picture on the ground is drawn: if it now wants a different size of it, its
    // pane is planned again and the engine is asked for the picture at that size.
    _checkPictures() {
      for (const pane of this.panes.values()) {
        for (const run of pane.runs) {
          if (run.kind !== 'image' || !run.layer) continue;
          if (imageAddress(run.layer.getUrl(), this._pictureSize(run.layer)) !== run.url) { this.touch(pane.name); break; }
        }
      }
    },

    // A pane's z-index, read off the pane element the app made it with, so the order on the map is the order the app
    // has always stacked its panes in.
    _paneZ(name) {
      const el = this.map.getPane && this.map.getPane(name);
      const z = el && el.style && +el.style.zIndex;
      return z || 400;
    },
    // Which panes draw, bottom to top.
    _paneOrder() {
      return Array.from(this.panes.values()).sort((a, b) => (a.z - b.z) || (a.name < b.name ? -1 : 1));
    },

    // Whether this object draws at all: it is on the map and it has geometry, or it is a marker this draws itself.
    _drawable(layer) {
      if (!layer._map) return false;
      if (layer._sunk) return true;
      return !!(layer instanceof ImageOverlay || geometryFor(layer));
    },

    /* Whether this marker is one the engine draws rather than the page.
     *
     * Only in a pane below the user's own objects: that is the whole point of it. A label in a pane over them was
     * already drawn over them as an element, and an element is what it stays (js/mapkit/html.js). The rest of the
     * rule - what the marker is made of - is the picture's (js/mapkit/picture.js). */
    takes(marker) {
      if (!kit.pictures) return false;
      const name = marker.options.pane || 'markerPane';
      if (this._paneZ(name) >= OVER_SHAPES) return false;
      return kit.pictures.takes(marker);
    },

    // Every pane drawn again from the beginning: the pictures have changed under them (a screen of another density).
    touchAll() { this.panes.forEach(pane => { pane.sig = ''; this.touch(pane.name); }); },

    /* How see-through a whole pane is drawn (js/datalayers.js: the data layers' own opacity slider).
     *
     * It used to be the pane element's opacity, and an element's opacity means nothing to what the engine draws:
     * every layer of the pane carries it instead, over each object's own. Changing it sets the paint properties of
     * the layers that are already there - no rebuild, so dragging the slider costs nothing. */
    setPaneOpacity(name, value) {
      const v = Math.max(0, Math.min(1, num(value, 1)));
      if (this.opacity.get(name) === v) return this;
      this.opacity.set(name, v);
      const pane = this.panes.get(name);
      if (!pane) return this;                       // nothing drawn there yet: it is read when something is
      for (const run of pane.runs) {
        for (const spec of (run.layers || [])) {
          const made = this._layerSpec('mb-d-' + name, spec, v);
          if (!made.paint) continue;
          for (const key in made.paint) { if (this.gl.getLayer(made.id)) this.gl.setPaintProperty(made.id, key, made.paint[key]); }
        }
      }
      return this;
    },
    paneOpacity(name) { const v = this.opacity.get(name); return v === undefined ? 1 : v; },

    // The pane's objects in the order they are drawn: the order the app asked for where it named them, the order
    // they were added otherwise. Kept until something is added, taken away or reordered, because a look at what is
    // under the pointer asks for it and the sort is the expensive half of that.
    _sortedOf(pane) {
      if (pane.sorted) return pane.sorted;
      let objs = pane.objs;
      if (this.order) {
        const rank = this.order;
        objs = objs
          .map((l, i) => ({ l, i, r: rank.has(kit.stamp(l)) ? rank.get(kit.stamp(l)) : Infinity }))
          .sort((a, b) => (a.r - b.r) || (a.i - b.i))
          .map(x => x.l);
      } else objs = objs.slice();
      pane.sorted = objs;
      return objs;
    },
    _objsOf(pane) { return this._sortedOf(pane).filter(l => this._drawable(l)); },

    /* The whole of what a pane tells the engine, worked out afresh: one source for everything it draws with lines
     * and fills, one more for each picture on the ground, and the layers in order.
     *
     * Everything of a pane in one source, rather than one per run: a source is a grid of tiles of its own, indexed
     * and cut up afresh whenever its contents change, so a hundred and fifty of them over the same ground is a
     * hundred and fifty times the indexing, the tiles and the memory, for the same objects. The runs then live in a
     * property each feature carries, and each layer draws the one run it is for. */
    _planOf(pane) {
      // The markers the engine draws are not part of the run planning: they are one run of their own, over the
      // rest of the pane (see _symbols).
      const objs = this._objsOf(pane).filter(l => !l._sunk);
      const items = objs.map((layer, i) => ({
        layer, index: i, parts: drawParts(layer),
        solo: layer instanceof ImageOverlay,
        box: boxOf(layer)
      }));
      const groups = planRuns(items);
      const features = [];
      const runs = [];
      const runOf = new Map();   // which run each object ended up in, for a test to read (js/testhooks.js)
      let patterns = false;
      groups.forEach((group, n) => {
        if (group.items.length === 1 && group.items[0].solo) { runs.push(this._imageRun(pane, group.items[0].layer)); return; }
        let hasFill = false, hasPattern = false, hasDot = false;
        let hasOffset = false;
        for (const item of group.items) {
          const geometry = geometryFor(item.layer);
          if (!geometry) continue;
          const props = propsOf(item.layer, item.index);
          props.run = n;
          features.push({ type: 'Feature', id: kit.stamp(item.layer), geometry, properties: props });
          runOf.set(kit.stamp(item.layer), n);
          if (props.k === 'dot') { hasDot = true; continue; }
          if (props.lo) hasOffset = true;
          if (props.fl) { if (props.pat) { hasPattern = patterns = true; } else hasFill = true; }
        }
        // In the order the planner counted on: the plain fill, the patterned one, a line layer per dash in the
        // order the dashes first appeared in this run, and the dots over all of them.
        const id = 'mb-d-' + pane.name + '-' + n;
        const layers = [];
        if (hasFill) layers.push({ id: id + '-fill', kind: 'fill', run: n });
        if (hasPattern) layers.push({ id: id + '-pat', kind: 'pat', run: n });
        group.keys.forEach((key, at) => layers.push({ id: id + '-l' + at, kind: 'line', dash: key, run: n, off: hasOffset }));
        if (hasDot) layers.push({ id: id + '-dot', kind: 'dot', run: n });
        runs.push({ kind: 'geo', layers, sig: layers.map(l => l.kind + (l.dash || '') + (l.off ? '+o' : '')).join(',') });
      });
      // The markers the engine draws for this pane, as one last run over everything else in it - which is where
      // they sat when they were elements over the pane's own canvas.
      const sym = this._symbols(pane, features, runs.length);
      if (sym) { runs.push(sym.run); sym.ids.forEach((n, id) => runOf.set(id, n)); }
      // Every pattern the pane asks for, registered with the engine, and each feature told what its tile is called
      // there. Done as the plan is made, so it holds whether the layers are built afresh or only the data replaced.
      if (patterns) this._needPatterns(features);
      return { runs, runOf, source: 'mb-d-' + pane.name, data: { type: 'FeatureCollection', features } };
    },

    /* The pane's markers, as point features of the one source the pane already has.
     *
     * Each carries the name of its picture, how far that picture's corner sits from the marker's place, and how
     * see-through it is; the engine draws them with one symbol layer, above everything else of the pane. A marker
     * whose picture is not ready yet is left out and the pane is drawn again when it arrives.
     *
     * The same label in two copies of the world is sent once: js/mgrs.js hands out one label per copy, and the
     * engine draws every copy of what it is given by itself. */
    _symbols(pane, features, n) {
      if (!kit.pictures) return null;
      const paneKey = pane.name + '\u0000' + kit.stamp(this.map);
      const markers = this._objsOf(pane).filter(l => l._sunk);
      if (!markers.length) { kit.pictures.inUse(paneKey, null); return null; }
      const ids = new Map();
      const seen = new Set();
      const using = new Set();   // the labels this pane draws with, so none of them is given back while it rests
      let any = false;
      for (let i = 0; i < markers.length; i++) {
        const marker = markers[i];
        const rec = kit.pictures.need(marker, pane.name, () => this.touch(pane.name));
        if (!rec) continue;
        const ll = marker.getLatLng();
        if (!ll) continue;
        using.add(rec.key);
        // Every marker is told where its picture sits, whether or not a symbol is sent for it: two markers at one
        // place with one picture between them are both drawn (once) and both clickable.
        marker._drawBox = rec.box;
        const lng = wrapLng(ll.lng);
        const key = rec.id + '\u0000' + lng.toFixed(6) + '\u0000' + ll.lat.toFixed(6);
        ids.set(kit.stamp(marker), n);
        if (seen.has(key)) continue;
        seen.add(key);
        features.push({
          type: 'Feature', id: kit.stamp(marker),
          geometry: { type: 'Point', coordinates: [lng, ll.lat] },
          properties: { k: 'sym', run: n, i, img: rec.id, off: rec.offset, op: num(marker.options.opacity, 1) }
        });
        any = true;
      }
      kit.pictures.inUse(paneKey, using);
      if (!any) return null;
      const id = 'mb-d-' + pane.name + '-' + n;
      return { run: { kind: 'geo', layers: [{ id: id + '-sym', kind: 'sym', run: n }], sig: 'sym' }, ids };
    },

    /* A picture on the ground: the engine's own image source, laid on the four corners it is drawn between.
     *
     * Its source, its layer and the mark it leaves in the pane's signature are all the object's own and none of
     * them is where it sits in the pane. The source so that an object added below it does not make the engine load
     * and decode the picture again; the layer so that a layer can never be left pointing at another picture's
     * source; and the signature so that a pane holding other pictures, or the same ones in another order, is built
     * afresh instead of being taken for the one that is already there - an undo rebuilds every object of a project,
     * so after one the pictures are different objects at the same places. */
    _imageRun(pane, layer) {
      const id = 'mb-i-' + kit.stamp(layer);
      const corners = groundCorners(layer);
      return {
        kind: 'image', id, layer,
        url: imageAddress(layer.getUrl(), this._pictureSize(layer)),
        coordinates: corners ? corners.map(ll => [ll.lng, ll.lat]) : null,
        opacity: num(layer.options.opacity, 1),
        layers: [{ id: id + '-img', kind: 'img' }],
        sig: 'image:' + id
      };
    },

    // How large a picture is drawn on screen now, in whole steps, so that a drawing is rasterized at the size it is
    // shown at rather than at whatever size it was written with - and so that a pan or a small zoom does not ask
    // for a new size on every frame.
    _pictureSize(layer) {
      const corners = imageCorners(layer, this.map);
      if (!corners) return 0;
      const across = Math.max(corners[0].distanceTo(corners[1]), corners[1].distanceTo(corners[2]));
      return pictureStep(across * (window.devicePixelRatio || 1));
    },

    _applyPane(name) {
      const pane = this.panes.get(name);
      if (!pane) return;
      const plan = this._planOf(pane);
      pane.runOf = plan.runOf;
      const sig = plan.runs.map(r => r.kind + '[' + r.sig + ']').join('|');
      if (sig === pane.sig) { this._update(pane, plan); return; }
      // Which picture each source that survives the rebuild is holding, so that one that is to change is told and
      // one that is not is left alone.
      const had = new Map();
      for (const run of pane.runs) if (run.kind === 'image') had.set(run.id, run.url);
      this._teardown(pane, plan);
      pane.runs = plan.runs;
      pane.sig = sig;
      // A build that does not finish leaves the pane half on the engine, and the signature would say it was whole:
      // every later change would then take the "only the data changed" road and draw into layers that are not
      // there, so the pane would stay empty until its signature happened to change. What was half built comes off
      // and the signature goes with it, which is what makes the next change to this pane build it again.
      try { this._build(pane, plan, had); } catch (e) { this._teardown(pane); throw e; }
    },

    // A pane whose layers are already right: only what they draw changes. A picture is looked up by the object it
    // belongs to and never by where it sits in the pane, so nothing of one picture can be told to another.
    _update(pane, plan) {
      const src = this.gl.getSource(plan.source);
      if (src) src.setData(plan.data);
      const was = new Map();
      for (const run of pane.runs) if (run.kind === 'image') was.set(run.id, run);
      for (const run of plan.runs) {
        if (run.kind !== 'image' || !run.coordinates) continue;
        const img = this.gl.getSource(run.id), before = was.get(run.id);
        if (!img || !before) continue;
        // Only a different picture, or the same one wanted at a different size, is loaded again.
        if (run.url !== before.url) img.updateImage({ url: run.url, coordinates: run.coordinates });
        else img.setCoordinates(run.coordinates);
        if (run.opacity !== before.opacity) this.gl.setPaintProperty(run.layers[0].id, 'raster-opacity', run.opacity);
      }
      pane.runs = plan.runs;
    },

    // Everything of this pane off the engine. A picture the plan about to be built still wants is left where it is:
    // taking its source away would have the engine load and decode the file again for nothing.
    _teardown(pane, plan) {
      const keep = new Set();
      if (plan) for (const run of plan.runs) if (run.kind === 'image') keep.add(run.id);
      for (const run of pane.runs) for (const l of run.layers) this.map.removeEngineLayer(l.id);
      // Every picture this pane ever put on the engine that the plan about to be built does not want goes, whether
      // or not the run it came from is still in the list: a source nobody draws from is a picture held in memory
      // for nothing, and one left behind under an object that no longer exists is a picture of the wrong place.
      for (const id of Array.from(pane.images || [])) {
        if (keep.has(id)) continue;
        if (this.gl.getSource(id)) this.gl.removeSource(id);
        pane.images.delete(id);
      }
      const src = 'mb-d-' + pane.name;
      if (this.gl.getSource(src)) this.gl.removeSource(src);
      pane.runs = [];
      pane.sig = '';
    },

    // Where this pane's layers go: under the first layer of the next pane that has one. Nothing above it means the
    // top of the drawing slot, and the facade puts that under the glow and over the base map (js/mapkit/map.js).
    _beforeOf(pane) {
      const order = this._paneOrder();
      let seen = false;
      for (const other of order) {
        if (other === pane) { seen = true; continue; }
        if (!seen) continue;
        for (const run of other.runs) for (const l of run.layers) if (this.gl.getLayer(l.id)) return l.id;
      }
      return undefined;
    },

    _build(pane, plan, had) {
      const before = this._beforeOf(pane);
      if (plan.data.features.length) this.gl.addSource(plan.source, SOURCE_OPTIONS(plan.data));
      for (const run of pane.runs) {
        if (run.kind === 'image') {
          if (!run.coordinates) continue;
          const src = this.gl.getSource(run.id);
          if (!src) this.gl.addSource(run.id, { type: 'image', url: run.url, coordinates: run.coordinates });
          else if (had && had.get(run.id) !== run.url) src.updateImage({ url: run.url, coordinates: run.coordinates });
          else src.setCoordinates(run.coordinates);
          pane.images = pane.images || new Set();
          pane.images.add(run.id);
          this.map.addEngineLayer({
            id: run.layers[0].id, type: 'raster', source: run.id,
            paint: { 'raster-opacity': run.opacity, 'raster-fade-duration': 0 }
          }, 'draw', before);
          continue;
        }
        for (const spec of run.layers) this.map.addEngineLayer(this._layerSpec(plan.source, spec, this.paneOpacity(pane.name)), 'draw', before);
      }
    },

    // One layer: which of the pane's features it draws (its run, and the part of an object it is for), and how.
    _layerSpec(source, spec, paneOpacity) {
      const base = { id: spec.id, source };
      const mine = rest => ['all', ['==', ['get', 'run'], spec.run]].concat(rest);
      // How see-through the whole pane is, over whatever each object asks for of its own.
      const op = paneOpacity === undefined ? 1 : paneOpacity;
      const dim = expr => (op >= 1 ? expr : ['*', expr, op]);
      if (spec.kind === 'fill') {
        return Object.assign(base, {
          type: 'fill',
          filter: mine([['==', ['get', 'fl'], 1], ['==', ['get', 'pat'], 0]]),
          layout: { 'fill-sort-key': ['get', 'i'] },
          paint: { 'fill-color': ['to-color', ['get', 'fc']], 'fill-opacity': dim(['get', 'fo']) }
        });
      }
      if (spec.kind === 'pat') {
        return Object.assign(base, {
          type: 'fill',
          filter: mine([['==', ['get', 'pat'], 1]]),
          layout: { 'fill-sort-key': ['get', 'i'] },
          paint: { 'fill-pattern': ['image', ['get', 'fpi']], 'fill-opacity': dim(['get', 'fo']) }
        });
      }
      if (spec.kind === 'dot') {
        return Object.assign(base, {
          type: 'circle',
          filter: mine([['==', ['get', 'k'], 'dot']]),
          layout: { 'circle-sort-key': ['get', 'i'] },
          paint: {
            'circle-radius': ['get', 'r'],
            'circle-color': ['to-color', ['get', 'fc']],
            'circle-opacity': dim(['case', ['==', ['get', 'fl'], 1], ['get', 'fo'], 0]),
            'circle-stroke-color': ['to-color', ['get', 'c']],
            'circle-stroke-width': ['case', ['==', ['get', 'st'], 1], ['get', 'w'], 0],
            'circle-stroke-opacity': dim(['get', 'o'])
          }
        });
      }
      if (spec.kind === 'sym') {
        return Object.assign(base, {
          type: 'symbol',
          filter: mine([['==', ['get', 'k'], 'sym']]),
          layout: {
            'icon-image': ['get', 'img'],
            'icon-anchor': 'top-left',
            'icon-offset': ['get', 'off'],
            // The app decides for itself what is worth showing (js/places.js, js/grids.js, js/declination.js), so
            // the engine shows everything it is given and never drops one for want of room.
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-padding': 0,
            'symbol-sort-key': ['get', 'i'],
            'symbol-z-order': 'viewport-y',   // further south in front, as an element further down the page was
            // upright whatever the camera does, as an element of the page is
            'icon-rotation-alignment': 'viewport',
            'icon-pitch-alignment': 'viewport'
          },
          paint: { 'icon-opacity': dim(['get', 'op']) }
        });
      }
      const dash = spec.dash.split('|');
      const array = dash[0] === '-' ? null : dash[0].split(',').map(Number);
      const paint = {
        'line-color': ['to-color', ['get', 'c']],
        'line-opacity': dim(['get', 'o']),
        'line-width': ['get', 'w']
      };
      if (array) paint['line-dasharray'] = array;
      // Only where a run really holds an offset stroke: a layer that asks for none is one expression less to read.
      if (spec.off) paint['line-offset'] = ['get', 'lo'];
      const layout = { 'line-cap': dash[1], 'line-join': dash[2], 'line-sort-key': ['get', 'i'] };
      // A stroke drawn beside its line (a chart band) runs outside the corner it turns, and a mitered corner
      // sharper than a right angle would run a long spike out of it. Past twice the width the corner is cut off
      // instead, which is what a chart band's corner looks like on paper.
      if (spec.off && layout['line-join'] === 'miter') layout['line-miter-limit'] = 2;
      return Object.assign(base, {
        type: 'line',
        filter: mine([['==', ['get', 'st'], 1], ['==', ['get', 'dk'], spec.dash], ['!=', ['get', 'k'], 'dot']]),
        layout,
        paint
      });
    },

    _needPatterns(features) {
      for (const f of features) {
        if (!f.properties.pat) continue;
        f.properties.fpi = ensurePattern(this.gl, f.properties.fp, f.properties.fc);
      }
    },

    /* ----- the selection glow and the identify highlight ----- */

    _applyHighlight() {
      const features = [];
      for (const pane of this.panes.values()) {
        for (const layer of pane.objs) {
          const kind = layer._drawHl;
          if (!kind || !layer._map) continue;
          const ident = kind === 'ident';
          if (layer instanceof ImageOverlay) {
            const corners = groundCorners(layer);
            if (!corners) continue;
            const ring = corners.map(ll => [ll.lng, ll.lat]);
            ring.push(ring[0].slice());
            features.push({
              type: 'Feature', geometry: { type: 'LineString', coordinates: ring },
              properties: { c: ident ? IDENT_COLOR : SELECT_COLOR, w: ident ? 3 : 2, b: 0, o: 1, dash: 1, dot: 0, r: 0 }
            });
            continue;
          }
          const geometry = geometryFor(layer);
          if (!geometry) continue;
          const glow = ident
            ? { c: IDENT_COLOR, w: 5, b: 0, o: 1 }
            : { c: SELECT_COLOR, w: num(layer.options.weight, 3) + 6, b: 4, o: 0.75 };
          // A dot is a place and a size in pixels, so its glow is a ring around it and not a line along anything.
          features.push({
            type: 'Feature', geometry,
            properties: extend({ dash: 0, dot: geometry.type === 'Point' ? 1 : 0, r: num(layer.options.radius, 10) }, glow)
          });
        }
      }
      const data = { type: 'FeatureCollection', features };
      if (!this.hlUp) {
        // Half of this on the engine is worse than none of it: the next glow would find the source already there
        // and be refused, and nothing would ever glow again. What was built comes off, and the next thing selected
        // builds it afresh.
        try { this._buildHighlight(data); } catch (e) { this._teardownHighlight(); throw e; }
        return;
      }
      const src = this.gl.getSource(HL_SRC);
      if (src) src.setData(data);
    },

    // Everything the glow puts on the engine, off again.
    _teardownHighlight() {
      for (const id of [HL_LAYER, HL_DASH_LAYER, HL_DOT_LAYER]) this.map.removeEngineLayer(id);
      if (this.gl.getSource(HL_SRC)) this.gl.removeSource(HL_SRC);
      this.hlUp = false;
    },

    // The glow's own source, and the three layers that draw from it: a line along what is selected, a dashed box
    // around a picture on the ground, and a ring around a dot.
    _buildHighlight(data) {
      {
        this.gl.addSource(HL_SRC, SOURCE_OPTIONS(data));
        const paint = {
          'line-color': ['to-color', ['get', 'c']],
          'line-width': ['get', 'w'],
          'line-opacity': ['get', 'o'],
          'line-blur': ['get', 'b']
        };
        this.map.addEngineLayer({
          id: HL_LAYER, type: 'line', source: HL_SRC,
          filter: ['all', ['==', ['get', 'dash'], 0], ['==', ['get', 'dot'], 0]],
          layout: { 'line-cap': 'round', 'line-join': 'round' }, paint
        }, 'top');
        this.map.addEngineLayer({
          id: HL_DASH_LAYER, type: 'line', source: HL_SRC, filter: ['==', ['get', 'dash'], 1],
          layout: { 'line-cap': 'butt', 'line-join': 'miter' },
          paint: Object.assign({}, paint, { 'line-dasharray': [3, 2] })
        }, 'top');
        this.map.addEngineLayer({
          id: HL_DOT_LAYER, type: 'circle', source: HL_SRC, filter: ['==', ['get', 'dot'], 1],
          paint: {
            'circle-radius': ['get', 'r'],
            'circle-opacity': 0,
            'circle-stroke-color': ['to-color', ['get', 'c']],
            'circle-stroke-width': ['get', 'w'],
            'circle-stroke-opacity': ['get', 'o']
          }
        }, 'top');
        this.hlUp = true;
      }
    },

    /* ----- pointer events ----- */

    // What is drawn at this pixel, top-most first. A pane that takes no pointer (the grids, the location dot) is
    // never an answer, as its elements never were.
    at(p, filter) {
      const look = lookAt(this.map);
      const order = this._paneOrder();
      for (let i = order.length - 1; i >= 0; i--) {
        const pane = order[i];
        const el = this.map.getPane && this.map.getPane(pane.name);
        if (el && el.style && el.style.pointerEvents === 'none') continue;
        const objs = this._objsOf(pane);
        for (let j = objs.length - 1; j >= 0; j--) {
          const layer = objs[j];
          if (layer.options.interactive === false) continue;
          if (filter && !filter(layer)) continue;
          if (hitTest.at(layer, p, look)) return layer;
        }
      }
      return null;
    },

    /* A pointer event from the engine. It belongs to whatever is drawn under it before it belongs to the map, and
     * it goes on to the map unless the object's own handler stopped it or the object does not pass its events on.
     *
     * A press, a click or a menu is answered on the spot - it has to be, and there is one of them at a time. A move
     * is not: what is under the pointer is a look at every object of every pane, and a mouse sends far more moves
     * than the screen draws frames, so the hover is worked out once a frame at the most, and not at all while the
     * map is on its way somewhere (a pointer dragging the map is over nothing). */
    _pointer(type, e) {
      // The pointer has left the map: there is no place to work a hover out from any more, so the frame that was
      // waiting for one, and the map arriving somewhere later, find nothing rather than the place it last was.
      if (type === 'mouseout') { this.pointerAt = null; this._setHover(null, e); return false; }
      if (type === 'mousemove' || type === 'mouseover') {
        this.pointerAt = e;
        if (!this.map.isMoving()) this._hoverSoon();
        // The object under the pointer hears the move as well, from where the last look left it.
        if (type === 'mousemove' && this.hover) this.hover.fire('mousemove', Object.assign({ layer: this.hover }, e), true);
        return false;
      }
      const target = this.at(e.containerPoint);
      if (!target) return false;
      // A marker answers with its own place, not the pointer's, as one drawn as an element always did
      // (js/mapkit/html.js): what the app does with the click is about the thing clicked, not about the pixel.
      let data = e;
      if (target._sunk && target.getLatLng) {
        const at = this.map.latLngToContainerPoint(target.getLatLng());
        data = Object.assign({}, e, { latlng: target.getLatLng(), containerPoint: at, layerPoint: at });
      }
      target.fire(type, Object.assign({ layer: target }, data), true);
      return !target.options.bubblingMouseEvents || !!(e.originalEvent && e.originalEvent._stopped);
    },

    _hoverSoon() {
      if (this.hoverFrame) return;
      const run = () => { this.hoverFrame = 0; if (this.pointerAt) this._setHover(this.at(this.pointerAt.containerPoint), this.pointerAt); };
      this.hoverFrame = window.requestAnimationFrame ? window.requestAnimationFrame(run) : setTimeout(run, 16);
    },

    // What the pointer is over now: the one it was over hears that it has been left, the new one that it has been
    // reached, and the cursor says whether there is anything there to click.
    _setHover(target, e) {
      if (target === this.hover) return;
      const was = this.hover;
      this.hover = target;
      if (was) was.fire('mouseout', Object.assign({ layer: was }, e), true);
      if (target) target.fire('mouseover', Object.assign({ layer: target }, e), true);
      const container = this.map.getContainer();
      if (container && container.classList) container.classList.toggle('mb-over-object', !!target);
    }
  };

  /* ---------------------------------------------------------------- what the objects and the map now do */

  // The three moments that put an object on the map, take it off again, or change what it looks like. Everything
  // above the kit goes through one of them already, so nothing above the kit changes.
  Path.include({
    onAdd(map) { map.drawing().add(this); },
    onRemove(map) { map.drawing().drop(this); },
    // Something about the object has changed. Every setter the model has ends here, so this is the one place that
    // has to say so: what was worked out about the object and kept (its GeoJSON, its box of ground) is no longer
    // the object, and its pane is drawn again on the next frame.
    redraw() {
      this._drawVer = (this._drawVer || 0) + 1;
      if (!this._map) return this;
      const draw = this._map.drawing();
      if (this._drawHl) draw.hlDirty = true;      // the glow follows the object it is around
      draw.touch(this._drawPane || this.options.pane || 'overlayPane');
      return this;
    },
    setStyle(style) { kit.setOptions(this, style); return this.redraw(); },
    bringToFront() { if (this._map) this._map.drawing().bring(this, true); return this; },
    bringToBack() { if (this._map) this._map.drawing().bring(this, false); return this; },
    // The glow of the selected object, and the identify highlight: line layers over everything, because an object
    // drawn by the engine has no element of its own to put a class on.
    setSelected(on) { return this._setHl(on ? 'sel' : null); },
    setHighlight(on) { return this._setHl(on ? 'ident' : null); },
    // A glow asked for while the object is off the map is remembered and drawn when it gets there: the app selects
    // an object and puts it back on the map in whichever order suits it (js/features.js shows a hidden object by
    // selecting it).
    _setHl(kind) {
      if (this._drawHl === kind) return this;
      this._drawHl = kind;
      if (this._map) { const draw = this._map.drawing(); draw.hlDirty = true; draw._schedule(); }
      return this;
    },
    // Where it is on screen, and whether a pixel is on it: the kit's own hit test, under the names the editing
    // work (js/edit/) and js/datalayers.js reach an object's drawing by.
    pxBounds() { return hitTest.box(this); },
    containsPoint(p) { return hitTest.at(this, p); }
  });
  // Circle took Path's setStyle by value when it was declared (a radius in meters is not a style), so it is handed
  // the new one too.
  Circle.include({ setStyle: Path.prototype.setStyle });

  ImageOverlay.include({
    onAdd(map) { map.drawing().add(this); },
    onRemove(map) { map.drawing().drop(this); },
    redraw() {
      this._drawVer = (this._drawVer || 0) + 1;
      if (!this._map) return this;
      const draw = this._map.drawing();
      if (this._drawHl) draw.hlDirty = true;
      draw.touch(this._drawPane || this.options.pane || 'overlayPane');
      return this;
    },
    setOpacity(opacity) { this.options.opacity = opacity; return this.redraw(); },
    setUrl(url) { this._url = url; return this.redraw(); },
    setBounds(bounds) { this._bounds = latLngBounds(bounds); return this.redraw(); },
    bringToFront() { if (this._map) this._map.drawing().bring(this, true); return this; },
    bringToBack() { if (this._map) this._map.drawing().bring(this, false); return this; },
    setSelected(on) { return Path.prototype._setHl.call(this, on ? 'sel' : null); },
    setHighlight(on) { return Path.prototype._setHl.call(this, on ? 'ident' : null); },
    _setHl: Path.prototype._setHl,
    // How far it is turned on screen. A plain image is square with the map; the app's own ground pictures keep their
    // angle beside the project (js/features.js, MB.GroundImage).
    drawAngle() { return 0; },
    pxBounds() { return hitTest.box(this); },
    containsPoint(p) { return hitTest.at(this, p); }
  });

  kit.Map.include({
    drawing() { return this._drawing || (this._drawing = new Renderer(this)); },
    // What is drawn at this pixel, top-most first: the one question js/mapkit/html.js and js/datalayers.js put to
    // this file. A filter narrows it ("only the user's own objects").
    drawnAt(p, filter) { return this.drawing().at(point(p), filter); },
    // How see-through a whole pane of drawn objects is (js/datalayers.js: the data opacity).
    setPaneOpacity(name, value) { this.drawing().setPaneOpacity(name, value); return this; },

    // The order the app draws its own objects in (js/store.js, MB.drawOrder: bottom-most first).
    setDrawOrder(list) { this.drawing().setOrder(list); return this; },
    /* What is really drawing this marker: the engine or the page, where its box is, and whether anything of it is
     * on screen. What a test asks instead of looking for an element (js/testhooks.js). */
    drawnMarker(marker) {
      if (!marker || !marker._map) return null;
      if (!marker._sunk) {
        const el = marker.getElement && marker.getElement();
        return { by: 'html', box: el ? elementBox(this, el) : null, shown: !!(el && el.style.visibility !== 'hidden') };
      }
      const b = marker._drawBox;
      const at = marker.getLatLng && marker.getLatLng();
      const p = at && this.latLngToContainerPoint(at);
      const size = this.getSize();
      const box = (b && p) ? { x: p.x + b[0], y: p.y + b[1], width: b[2], height: b[3] } : null;
      const gl = this.engine();
      const ready = !!(b && gl && gl.hasImage && kit.pictures && gl.hasImage(pictureIdOf(this, marker)));
      const shown = !!(box && ready && box.x + box.width > 0 && box.y + box.height > 0 && box.x < size.x && box.y < size.y);
      return { by: 'engine', box, shown };
    },

    // What the engine is really drawing for a picture on the ground: the layer, the source that layer draws from,
    // where its corners are, how see-through it is, and where in the stack it sits. Null where it draws none.
    drawnPictureOf(layer) {
      if (!layer) return null;
      const pane = this.drawing().panes.get(layer._drawPane || layer.options.pane || 'overlayPane');
      const run = pane && pane.runs.find(r => r.kind === 'image' && r.layer === layer);
      const id = run && run.layers[0].id, spec = id && this.engine().getLayer(id);
      if (!spec) return null;
      const src = this.engine().getSource(spec.source);
      return {
        layer: id, source: spec.source,
        url: src ? src.url : null,
        coordinates: src && src.coordinates ? src.coordinates.map(c => c.slice()) : null,
        opacity: this.engine().getPaintProperty(id, 'raster-opacity'),
        at: this._layerStack.indexOf(id)
      };
    },
    // How many pictures on the ground the map is drawing: one layer each, whatever pane they are in.
    drawnPictures() {
      let n = 0;
      for (const pane of this.drawing().panes.values()) for (const run of pane.runs) if (run.kind === 'image') n++;
      return n;
    },
    // Which run of its pane an object is drawn in (null: it is not drawn). Objects of one run share a set of
    // layers, so where two of them must not be drawn in that set's order, they are in different runs.
    drawRunOf(layer) {
      if (!layer) return null;
      const pane = this.drawing().panes.get(layer._drawPane || layer.options.pane || 'overlayPane');
      const run = pane && pane.runOf && pane.runOf.get(kit.stamp(layer));
      return run === undefined ? null : run;
    },
    // Everything waiting for the next frame, drawn now: what a test and a screenshot wait on.
    drawNow() { this.drawing().flush(); return this; }
  });

  // The box an element of the page covers, in pixels of the map's own element.
  function elementBox(map, el) {
    const r = el.getBoundingClientRect(), m = map.getContainer().getBoundingClientRect();
    return { x: r.left - m.left, y: r.top - m.top, width: r.width, height: r.height };
  }
  // What the engine calls this marker's picture, if it has one yet.
  function pictureIdOf(map, marker) {
    const rec = kit.pictures && kit.pictures.recordOfMarker(marker);
    return rec ? rec.id : '';
  }

  kit.Bounds = Bounds;
  kit.bounds = (a, b) => (a instanceof Bounds ? a : new Bounds(a, b));
  kit.hitTest = hitTest;
  // The pure parts, for the tests and for whoever reads them: object to GeoJSON, object to paint, and the cut.
  kit.draw = { geometryOf, boxOf, propsOf, drawParts, slotsOf, planRuns, dashOf, circleRing, groundCorners, patternId, lookAt, copyShifts,
    imageAddress, pictureStep, worldCopies, RUN_MAX, RUNS_MAX,
    SLOT_FILL, SLOT_PATTERN, SLOT_LINE, SLOT_DOT };
})(window.MB);
