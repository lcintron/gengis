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
 *   the feature (data-driven paint), so a style change is new feature properties and not a new layer. A dash is, too,
 *   with the ends and the corners of the stroke: the engine takes it in line widths, and the app writes its dashes in
 *   pixels scaled by the stroke's own width (MB.dashArrayFor), so the same dash is the same array at every weight.
 *   (A few dashes cannot be read off an object without changing their length: those have a layer each, see ownDash.)
 *   A picture on the ground has a source of its own, because the engine draws one from an image and not from points.
 *
 * Draw order, exactly
 *   The panes keep the order they always had (their z-index, read off the pane element): the grids and the data
 *   layers below the user's objects, the live traffic and the location dot above them. Inside a pane the objects are
 *   drawn in list order (MB.drawOrder for the user's own, the order they were added for everything else).
 *
 *   One engine layer draws many objects at once, which is what makes 2,000 of them cheap - but a layer is a layer:
 *   every fill in it is under every line in it. So the objects of a pane are put into runs, and a run is one layer of
 *   plain fills, one of patterned ones, one of solid strokes, one of dashed ones and one of dots, in that order (and
 *   only those it has something for). A layer costs a draw for every tile on every frame, so the runs are as few as
 *   they can be: an object goes into the lowest run that leaves it over everything it was put over and really
 *   touches - and where two objects do not touch, neither is over the other, whatever the list says.
 *
 *   Whether two of them touch is a question of their ink: the paths themselves, and how wide the strokes along them
 *   are drawn. A stroke is so many pixels wide whatever the zoom, so what lies clear of it close up is under it from
 *   further out. A plan is therefore made for a zoom two below the one on screen, where everything that touches in
 *   the zooms above it touches as well, and holds for six; it is made again only when the view has left those, in
 *   idle time (_think), and nothing is sent unless it comes out different. Between two plans an edit looks only at
 *   what the edited objects touch.
 *
 *   Which run an object is in is a property it carries, and each layer draws the one run it is for, so a pane is
 *   one source however many runs it has: a source is a grid of tiles of its own, and sixty of them over the same
 *   ground is sixty times the indexing and the memory for the same objects.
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
 *     "what is under this pixel". A filled shape is hit anywhere inside it, unless it was made with
 *     `hitStroke: true`, which hits its outline only and leaves what it covers within reach of a click.
 *
 * Nothing here assumes a flat map: a place becomes a pixel through the engine's own projection the moment the camera
 * is turned or tilted, and through the kit's own Web Mercator arithmetic while it is not (which is the same pixel,
 * without a call into the engine per vertex).
 *
 * The box, the distance to a segment and the hit test of a shape are adapted from Leaflet 1.9.4 (BSD 2-Clause:
 * js/mapkit/LICENSE-leaflet).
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

  /* The same dash for a layer that reads it off each object, or null where one of those cannot draw it. The engine
   * hands an object's dash on with its length as a whole number of line widths: a dotted line, a dot every 2.2
   * widths, would have one every 2. Written out five times over it is 11 long, and the very same line. (It is drawn
   * from a strip 256 texels long, so a dash that would have to be written out for longer than this many widths
   * would come out coarse, and is better off in a layer of its own.) */
  const SHARED_DASH_MAX = 24;
  function sharedDash(array) {
    const length = array.reduce((sum, v) => sum + v, 0);
    if (!(length > 0)) return null;
    for (let times = 1; times === 1 || times * length <= SHARED_DASH_MAX; times++) {
      const whole = Math.round(length * times);
      if (Math.abs(length * times - whole) > 0.004 * times || (times > 1 && array.length % 2)) continue;
      const out = [];
      for (let n = 0; n < times; n++) out.push(...array);
      out[out.length - 1] += whole - length * times + 1e-6;    // never a hair under the whole number: it is cut, not rounded
      return out[out.length - 1] >= 0 ? out : null;
    }
    return null;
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

  // The object as the engine is given it, kept with the object until it changes: which run it is in and where in the
  // order are the plan's to say, and are written into it as each plan is made.
  function featureFor(layer) {
    const c = cacheOf(layer);
    if (!('f' in c)) {
      const geometry = geometryFor(layer);
      c.f = geometry && { type: 'Feature', id: kit.stamp(layer), geometry, properties: propsOf(layer, 0) };
    }
    return c.f;
  }

  function propsOf(layer, index) {
    const o = layer.options;
    const dash = dashOf(o);
    const stroke = o.stroke !== false && num(o.weight, 3) > 0;
    const dot = layer instanceof CircleMarker && !(layer instanceof Circle);
    const fill = !!o.fill;
    const pattern = fill && o.fillPattern && o.fillPattern !== 'solid' ? String(o.fillPattern) : '';
    return {
      i: index,                                   // where it is in the order: the sort key inside a layer
      run: 0,                                     // which run it is in
      k: dot ? 'dot' : 'path',
      st: stroke ? 1 : 0,
      fl: fill ? 1 : 0,
      c: String(o.color || '#3388ff'),
      o: num(o.opacity, 1),
      w: num(o.weight, 3),
      fc: String(o.fillColor || o.color || '#3388ff'),
      fo: num(o.fillOpacity, 0.2),
      r: num(o.radius, 10),
      // Which stroke layer it is in, and the dash, in line widths, with the ends and the corners of the stroke. The
      // engine reads all three off the object, so the dashed strokes of a run are one layer (but see ownDash); the
      // solid ones are another, because they are drawn without looking a dash up and sharper for it.
      ds: strokeSlot(drawParts(layer)),
      da: (dash.array && sharedDash(dash.array)) || [],
      cap: dash.cap,
      jn: dash.join,
      // How far the stroke is drawn beside the line rather than on it, in px: positive to the right of the way the
      // line runs, as the engine measures it. The app's chart band symbols are drawn with it (js/datalayers.js);
      // everything else leaves it at 0, and a run in which every object does costs nothing for it.
      lo: num(o.lineOffset, 0),
      fp: pattern,
      pat: pattern ? 1 : 0
    };
  }

  /* ---------------------------------------------------------------- the ink of an object
   * What the cut needs to know of an object to say whether it touches another: its paths in the projection the map
   * draws in (the whole world one unit across, y running down), the box they fill, how far its ink reaches from
   * them in pixels, and which of a run's layers it is drawn in. */

  // The pane the user's own objects are drawn in: a marker in a pane below this is drawn by the engine.
  const OVER_SHAPES = 400;
  // A longitude in the one copy of the world a place is written in, so the same label in two copies is sent once.
  const wrapLng = lng => { const x = (lng + 180) % 360; return (x < 0 ? x + 360 : x) - 180; };

  // The run the markers the engine draws are said to be in: over every other of their pane, however many it has.
  const SYMBOLS_RUN = 1e6;

  // The layers of a run, bottom to top. NONE: an object draws nothing of that kind.
  const NONE = -9;
  const SLOT_NAMES = ['fill', 'pat', 'line', 'dash', 'dot'];
  const SLOT_IMAGE = -1, SLOT_FILL = 0, SLOT_PATTERN = 1, SLOT_LINE = 2, SLOT_DASH = 3, SLOT_DOT = 4;

  // A dash no shared layer can draw (sharedDash) has one of its own in every run it is in, between the shared one
  // and the dots: its slot says which, and never changes.
  const ownDashes = new Map();         // slot -> { array, cap, name }
  const ownSlots = new Map();          // the dash and its ends, in one string -> its slot
  function ownDash(dash) {
    const key = dash.array.join(',') + '|' + dash.cap;
    let slot = ownSlots.get(key);
    if (!slot) {
      const n = ownSlots.size + 1;
      ownSlots.set(key, slot = SLOT_DASH + 1 - 1 / (n + 1));
      ownDashes.set(slot, { array: dash.array, cap: dash.cap, name: 'dash' + n });
    }
    return slot;
  }

  // What an object draws: a fill (plain or patterned), a stroke (solid or dashed), a dot. This is the whole of what
  // the cut and the layers of a run are decided by.
  function drawParts(layer) {
    const o = layer.options;
    if (layer instanceof CircleMarker && !(layer instanceof Circle)) return { fill: null, dash: null, dot: true };
    const stroke = o.stroke !== false && num(o.weight, 3) > 0;
    const pattern = !!(o.fill && o.fillPattern && o.fillPattern !== 'solid');
    const parts = { fill: o.fill ? (pattern ? 'pattern' : 'solid') : null, dash: stroke ? 'solid' : null, dot: false };
    const dash = stroke && o.dashArray ? dashOf(o) : null;
    if (dash && dash.array) { parts.dash = 'dashed'; if (!sharedDash(dash.array)) parts.slot = ownDash(dash); }
    return parts;
  }

  // The layer its fill is drawn in, and the layer its stroke is (a dot is ink around a place, as a stroke is ink
  // along a path).
  const fillSlot = parts => (parts.fill === 'pattern' ? SLOT_PATTERN : parts.fill ? SLOT_FILL : NONE);
  const strokeSlot = parts => (parts.dot ? SLOT_DOT : parts.dash === null ? NONE : parts.dash === 'solid' ? SLOT_LINE : parts.slot || SLOT_DASH);

  // Half a pixel of every edge is drawn half see-through, to smooth it: that much further out there is still ink.
  const EDGE = 0.5;
  // A path of more points than this is boxed in pieces, so that what is nowhere near most of it says so at once.
  const PIECE = 24;

  // `known`: the inks of the plan at hand, in order, and `next` where in them this one would come. An undo builds
  // every object of the project again, and one that is where and how it was takes the ink it had, which is how an
  // edit of one object is known for that (runsAfter).
  function inkOf(layer, known, next) {
    const c = cacheOf(layer);
    if ('ink' in c) return c.ink;
    const o = layer.options, g = geometryFor(layer);
    let ink = null;
    if (g) {
      const parts = drawParts(layer), polygon = g.type === 'Polygon' || g.type === 'MultiPolygon';
      const paths = g.type === 'Point' ? [[g.coordinates, g.coordinates]]
        : g.type === 'LineString' ? [g.coordinates]
          : g.type === 'MultiPolygon' ? [].concat(...g.coordinates) : g.coordinates;
      const w = parts.dash !== null || (parts.dot && o.stroke !== false) ? num(o.weight, 3) : 0;
      const beside = num(o.lineOffset, 0);
      let reach = w / 2;
      // A dot stands upright on the map, so on a tilted one it lies over twice the ground its radius says (the
      // steepest tilt there is, js/mapkit/map.js).
      if (parts.dot) reach = (num(o.radius, 10) + w) * 2;
      // A corner that is not rounded, a square end and a stroke beside its line reach further than half the width:
      // twice as far at the most, which is where the engine cuts a mitered corner off.
      else if (beside || o.lineJoin === 'miter' || o.lineCap === 'square') reach = (reach + Math.abs(beside)) * 2;
      const how = {
        reach, fill: fillSlot(parts), stroke: strokeSlot(parts), close: !!parts.fill && !polygon,
        // How far to either side of its own outline a shape's stroke hides everything under it.
        cover: polygon && parts.dash === 'solid' && !beside && num(o.opacity, 1) >= 1 ? w / 2 : 0
      };
      // The engine smooths the edges of a fill layer once all of its fills are drawn, so the edge of a shape with no
      // stroke over it is ink of its own, half a step above the fills.
      how.edge = how.stroke === NONE && how.fill !== NONE;
      if (how.edge) { how.stroke = how.fill + 0.5; how.reach = EDGE; }
      ink = (known && known.slice(next, next + 4).find(was => was && samePaths(was.paths, paths) && Object.keys(how).every(k => was[k] === how[k]))) ||
        Object.assign(pathsInk(paths, how.close), how);
    }
    c.ink = ink;
    return ink;
  }
  // A picture's: the four corners it is drawn between, filled. Asked for afresh every time, because how far it is
  // turned is held beside the object and not in it (js/features.js).
  function pictureInk(layer) {
    const corners = groundCorners(layer);
    if (!corners) return null;
    const paths = [corners.map(ll => [ll.lng, ll.lat])];
    if (layer._drawInk && samePaths(layer._drawInk.paths, paths)) return layer._drawInk;
    return (layer._drawInk = Object.assign(pathsInk(paths, true), { reach: 0, fill: SLOT_IMAGE, stroke: NONE, cover: 0, edge: false }));
  }
  const samePaths = (a, b) => a.length === b.length && a.every((path, i) => path.length === b[i].length &&
    path.every((c, k) => c[0] === b[i][k][0] && c[1] === b[i][k][1]));

  // The paths themselves. `xy` is every point of every path, one after another; a piece is a stretch of one path and
  // its box: [first point, last point, west, north, east, south].
  function pathsInk(paths, close) {
    const xy = [], pieces = [], starts = [];
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let at = 0;
    for (const path of paths) {
      if (path.length < 2) continue;
      const from = at;
      for (let k = 0; k < path.length; k++) {
        const c = path[k], sin = Math.sin(c[1] * DEG);
        const y = 0.5 - 0.25 * Math.log((1 + sin) / (1 - sin)) / Math.PI;
        xy.push((c[0] + 180) / 360, y < 0 ? 0 : y > 1 ? 1 : y);
        at++;
      }
      if (close) { xy.push(xy[2 * from], xy[2 * from + 1]); at++; }
      starts.push(from);
      for (let a = from; a < at - 1; a += PIECE) {
        const b = Math.min(a + PIECE, at - 1);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = a; k <= b; k++) {
          const x = xy[2 * k], y = xy[2 * k + 1];
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        pieces.push([a, b, x0, y0, x1, y1]);
        if (x0 < box[0]) box[0] = x0;
        if (y0 < box[1]) box[1] = y0;
        if (x1 > box[2]) box[2] = x1;
        if (y1 > box[3]) box[3] = y1;
      }
    }
    return { paths, xy, pieces, starts, box: pieces.length ? box : null };
  }

  /* Everything below asks about two objects, `a` and `b`, with `a` moved `dx` to the east (a whole world, where one
   * of them lies across the antimeridian). `work` counts the steps taken. Past `enough` of them there is no more use
   * for the answer: whoever asked has given up (placing, runsAfter), so it is left at once, whatever it is by then. */
  let work = 0, enough = Infinity;

  // How far the point is from the segment, squared.
  function sqToSeg(px, py, ax, ay, bx, by) {
    let dx = bx - ax, dy = by - ay;
    const len = dx * dx + dy * dy;
    if (len > 0) {
      let t = ((px - ax) * dx + (py - ay) * dy) / len;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      ax += dx * t; ay += dy * t;
    }
    dx = px - ax; dy = py - ay;
    return dx * dx + dy * dy;
  }

  // How close the two come to one another, path to path: CLOSE within `close`, NEAR within `m`, 0 not even that. With
  // an `eps` it goes on looking past the first of those, for more: TOUCH where they come within that of one another,
  // CROSS where one plainly goes across the other by more than that.
  const NEAR = 1, CLOSE = 2, TOUCH = 3, CROSS = 4;
  function pathsNear(a, b, dx, m, close, eps) {
    const A = a.xy, B = b.xy, far = m * m, sq = close < 0 ? -1 : close * close, least = eps * eps;
    let near = 0;
    const bx0 = b.box[0] - m - dx, by0 = b.box[1] - m, bx1 = b.box[2] + m - dx, by1 = b.box[3] + m;
    for (const p of a.pieces) {
      if (p[4] < bx0 || p[2] > bx1 || p[5] < by0 || p[3] > by1) continue;
      if (work > enough) return CLOSE;
      for (const q of b.pieces) {
        work++;
        const x0 = q[2] - m, y0 = q[3] - m, x1 = q[4] + m, y1 = q[5] + m;
        if (p[4] + dx < x0 || p[2] + dx > x1 || p[5] < y0 || p[3] > y1) continue;
        for (let k = p[0]; k < p[1]; k++) {
          const ax = A[2 * k] + dx, ay = A[2 * k + 1], cx = A[2 * k + 2] + dx, cy = A[2 * k + 3];
          const sx0 = ax < cx ? ax : cx, sx1 = ax < cx ? cx : ax, sy0 = ay < cy ? ay : cy, sy1 = ay < cy ? cy : ay;
          if (sx1 < x0 || sx0 > x1 || sy1 < y0 || sy0 > y1) continue;
          work += q[1] - q[0];
          for (let l = q[0]; l < q[1]; l++) {
            const ex = B[2 * l], ey = B[2 * l + 1], fx = B[2 * l + 2], fy = B[2 * l + 3];
            if ((ex < fx ? fx : ex) + m < sx0 || (ex < fx ? ex : fx) - m > sx1 ||
              (ey < fy ? fy : ey) + m < sy0 || (ey < fy ? ey : fy) - m > sy1) continue;
            // crossing one another
            const s1 = (cx - ax) * (ey - ay) - (cy - ay) * (ex - ax), s2 = (cx - ax) * (fy - ay) - (cy - ay) * (fx - ax);
            if ((s1 > 0) !== (s2 > 0)) {
              const s3 = (fx - ex) * (ay - ey) - (fy - ey) * (ax - ex), s4 = (fx - ex) * (cy - ey) - (fy - ey) * (cx - ex);
              if ((s3 > 0) !== (s4 > 0)) {
                const la = eps * Math.sqrt((cx - ax) * (cx - ax) + (cy - ay) * (cy - ay)), lb = eps * Math.sqrt((fx - ex) * (fx - ex) + (fy - ey) * (fy - ey));
                if (!eps) return CLOSE;
                if (Math.min(Math.abs(s1), Math.abs(s2)) > la && Math.min(Math.abs(s3), Math.abs(s4)) > lb) return CROSS;
                near = TOUCH;
                continue;
              }
            }
            // or not, and then an end of one of them is where they come closest
            const d = Math.min(sqToSeg(ex, ey, ax, ay, cx, cy), sqToSeg(fx, fy, ax, ay, cx, cy),
              sqToSeg(ax, ay, ex, ey, fx, fy), sqToSeg(cx, cy, ex, ey, fx, fy));
            if (d <= sq) {
              if (!eps) return CLOSE;
              if (d <= least) near = TOUCH; else if (near < CLOSE) near = CLOSE;
            } else if (!near && d <= far) near = NEAR;
          }
        }
      }
    }
    return near;
  }

  // Whether the point is inside the shape, by the even-odd rule the shapes are filled with; and, where `by` is
  // given, that much inside it at the least.
  function insideInk(x, y, b, by) {
    const B = b.xy;
    if (x < b.box[0] || x > b.box[2] || y < b.box[1] || y > b.box[3]) return false;
    let into = false;
    for (const q of b.pieces) {
      work += q[1] - q[0];
      for (let l = q[0]; l < q[1]; l++) {
        const ex = B[2 * l], ey = B[2 * l + 1], fx = B[2 * l + 2], fy = B[2 * l + 3];
        if (by && sqToSeg(x, y, ex, ey, fx, fy) <= by * by) return false;
        if ((ey > y) !== (fy > y) && x < (fx - ex) * (y - ey) / (fy - ey) + ex) into = !into;
      }
    }
    return into;
  }
  // Whether one whole path of `a` is inside `b`, for two that come nowhere near one another's outlines: one point of
  // the path answers for all of it.
  function pathWithin(a, b, dx) {
    for (const at of a.starts) {
      const x = a.xy[2 * at] + dx, y = a.xy[2 * at + 1];
      if (x < b.box[0] || x > b.box[2] || y < b.box[1] || y > b.box[3]) continue;
      if (insideInk(x, y, b, 0) || crossesItself(b)) return true;
    }
    return false;
  }
  // Whether the outline goes across itself. What the engine fills of such a shape is not what the even-odd rule says
  // is inside it, so anywhere in its box counts as inside. Asked of few, and answered once.
  function crossesItself(a) {
    if (a.crosses !== undefined) return a.crosses;
    const A = a.xy;
    const side = (o, p, q) => (A[2 * p] - A[2 * o]) * (A[2 * q + 1] - A[2 * o + 1]) - (A[2 * p + 1] - A[2 * o + 1]) * (A[2 * q] - A[2 * o]);
    for (let m = 0; m < a.pieces.length; m++) for (let n = m; n < a.pieces.length; n++) {
      const p = a.pieces[m], q = a.pieces[n];
      if (work > enough) return true;
      if (p[4] < q[2] || p[2] > q[4] || p[5] < q[3] || p[3] > q[5]) continue;
      work += (p[1] - p[0]) * (q[1] - q[0]);
      for (let k = p[0]; k < p[1]; k++) for (let l = m === n ? k + 2 : q[0]; l < q[1]; l++) {
        if (side(k, k + 1, l) * side(k, k + 1, l + 1) < 0 && side(l, l + 1, k) * side(l, l + 1, k + 1) < 0) return (a.crosses = true);
      }
    }
    return (a.crosses = false);
  }

  // Whether a path of `a` goes into the shape `b`, further than `eps`: running along its outline, or up to it, is
  // not going in.
  function goesInto(a, b, dx, eps) {
    const A = a.xy, B = b.xy, stops = [];
    for (const p of a.pieces) {
      if (p[4] + dx < b.box[0] || p[2] + dx > b.box[2] || p[5] < b.box[1] || p[3] > b.box[3]) continue;
      for (let k = p[0]; k < p[1]; k++) {
        const ax = A[2 * k] + dx, ay = A[2 * k + 1], cx = A[2 * k + 2] + dx, cy = A[2 * k + 3];
        if (Math.max(ax, cx) < b.box[0] || Math.min(ax, cx) > b.box[2] || Math.max(ay, cy) < b.box[1] || Math.min(ay, cy) > b.box[3]) continue;
        if (work > enough) return true;
        const ux = cx - ax, uy = cy - ay, len = Math.sqrt(ux * ux + uy * uy);
        if (!len) { if (insideInk(ax, ay, b, eps)) return true; continue; }
        // Where along this segment it meets a corner of the outline: between two such places, and its own two ends,
        // it is either in or out the whole way.
        stops.length = 0; stops.push(0, 1);
        for (const q of b.pieces) {
          work += q[1] - q[0];
          for (let l = q[0]; l < q[1]; l++) {
            const ex = B[2 * l], ey = B[2 * l + 1], fx = B[2 * l + 2], fy = B[2 * l + 3];
            const dc = (ux * (ey - ay) - uy * (ex - ax)) / len, dd = (ux * (fy - ay) - uy * (fx - ax)) / len;
            if (Math.abs(dc) <= eps) { const t = ((ex - ax) * ux + (ey - ay) * uy) / (len * len); if (t > 0 && t < 1) stops.push(t); }
            if (!(dc > eps && dd < -eps) && !(dc < -eps && dd > eps)) continue;
            const wx = fx - ex, wy = fy - ey, wide = Math.sqrt(wx * wx + wy * wy);
            const da = (wx * (ay - ey) - wy * (ax - ex)) / wide, db = (wx * (cy - ey) - wy * (cx - ex)) / wide;
            if ((da > eps && db < -eps) || (da < -eps && db > eps)) return true;       // straight across the outline
          }
        }
        if (insideInk(ax, ay, b, eps)) return true;
        stops.sort((x, y) => x - y);
        for (let n = 1; n < stops.length; n++) {
          const t = (stops[n - 1] + stops[n]) / 2;
          if (stops[n] > stops[n - 1] && insideInk(ax + ux * t, ay + uy * t, b, eps)) return true;
        }
      }
    }
    return false;
  }
  // A place inside the shape: half way along the widest stretch of it at some height that no corner is at.
  function placeInside(a) {
    const A = a.xy, xs = [];
    const y0 = a.box[1], h = a.box[3] - y0;
    for (const f of [0.4871, 0.2713, 0.7391, 0.0917, 0.9133]) {
      const y = y0 + h * f;
      xs.length = 0;
      for (const p of a.pieces) for (let k = p[0]; k < p[1]; k++) {
        const ay = A[2 * k + 1], cy = A[2 * k + 3];
        if ((ay > y) !== (cy > y)) xs.push(A[2 * k] + (A[2 * k + 2] - A[2 * k]) * (y - ay) / (cy - ay));
      }
      xs.sort((p, q) => p - q);
      let wide = 0, x = 0;
      for (let n = 1; n < xs.length; n += 2) if (xs[n] - xs[n - 1] > wide) { wide = xs[n] - xs[n - 1]; x = (xs[n] + xs[n - 1]) / 2; }
      if (wide > 0) return [x, y];
    }
    return null;
  }
  // Whether the two lie beside one another: they may share a border, but no ground.
  function areBeside(a, b, dx, eps) {
    // Their boxes no more than touch: nothing of one can be in the other.
    if (a.box[2] + dx - b.box[0] <= eps || b.box[2] - a.box[0] - dx <= eps || a.box[3] - b.box[1] <= eps || b.box[3] - a.box[1] <= eps) return true;
    if (goesInto(a, b, dx, eps) || (b.fill !== NONE && crossesItself(b))) return false;
    if (a.fill === NONE) return true;
    if (crossesItself(a)) return false;
    if (goesInto(b, a, -dx, eps)) return false;
    const at = placeInside(a);
    return !at || !insideInk(at[0] + dx, at[1], b, 0);
  }

  /* What two objects are to one another at `px` pixels to the width of the world, `b` being the upper of the two in
   * the user's order. 0: their ink meets nowhere. 1: it meets, and in one run it would be in the right order there.
   * 2: something of `a` is in a higher layer than something of `b` and those two meet, so in one run `b` would come
   * out under `a`.
   *
   * One meeting does not count as the last: two objects that lie beside one another and share a border, as parcels
   * do, where the stroke of the upper one runs along that border and is wide and opaque enough to hide it. The lower
   * one's stroke then comes no further into the upper one's fill than the upper one's own stroke covers, and which
   * of those two is over the other is nowhere to be seen. */
  function meeting(a, b, dx, px, eps) {
    const strokes = a.stroke > b.stroke && b.stroke !== NONE;
    const over = b.fill !== NONE && a.stroke > b.fill;            // a stroke of a's, a fill of b's
    const fills = b.fill !== NONE && a.fill > b.fill;
    const any = a.reach + b.reach + 2 * EDGE;
    const wrong = strokes ? any : over ? a.reach + 2 * EDGE : fills ? 2 * EDGE : -1;
    // That close, and there is nothing more to ask - but the bare edge of a shape is nothing to the one beside it.
    const settled = !a.edge && (strokes || (over && a.reach > b.cover));
    const near = pathsNear(a, b, dx, any / px, wrong / px, settled ? 0 : eps);
    if (near >= CLOSE && (settled || (near === CROSS && wrong >= 0))) return 2;
    if (near >= TOUCH) return wrong >= 0 && !areBeside(a, b, dx, eps) ? 2 : 1;
    // Their outlines meet nowhere: one may still lie wholly inside the other.
    if (b.fill !== NONE && pathWithin(a, b, dx)) return over || fills ? 2 : 1;
    if (a.fill !== NONE && pathWithin(b, a, -dx)) return fills ? 2 : 1;
    return near ? 1 : 0;
  }

  /* ---------------------------------------------------------------- the runs
   * Which objects of a pane share a set of layers: pure arithmetic, so it can be read and tested without a map
   * (tests/mapkitdraw.test.js).
   *
   * An object goes into the lowest run it can: not below any object under it that it meets, and above the ones
   * whose ink would come out over it if they shared a run. What it does not meet is no reason for anything, however
   * far apart in the list the two are - so a pane has as many runs as its deepest pile of objects needs, and not as
   * many as there are places in the list where a fill follows a stroke.
   *
   * That takes a question for every two that come near one another, and from far out, where a stroke is as wide as a
   * whole object, thousands of them all do. So it is never asked of a whole pane of thousands while somebody waits
   * for it (Renderer._quick):
   *   placing    the whole of it, in as many slices as there is idle time for;
   *   runsAfter  after an edit: only what the edited objects touch, everything else stays where it was;
   *   plainRuns  a rule of boxes, for the meantime and for a pane where the first one takes too long to be had. */

  /* Whether two boxes of ground share any ground. Boxes that only touch - along an edge, at a corner - share no
   * area, so nothing in one of them can be drawn over anything in the other.
   * A straight line's box is flat (no height, or no width), and a flat box has no area to share: it shares all the
   * ground it has with whatever it meets, so for one of those meeting is enough. */
  const boxesOverlap = (a, b) => {
    if (a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]) return false;   // nothing in common at all
    if (a[2] > b[0] && a[0] < b[2] && a[3] > b[1] && a[1] < b[3]) return true;    // ground in common
    return a[0] === a[2] || a[1] === a[3] || b[0] === b[2] || b[1] === b[3];      // touching, and one of them flat
  };

  // A pane never has more runs than this (a picture on the ground adds one of its own): a pile of many hundreds of
  // filled shapes, each over the one before it, would otherwise be a layer per object, which the engine would not
  // survive. Past it an object joins the last run, where the sort keys still keep fill under fill and line under
  // line and only a fill over a stroke can come out wrong. The cap is what a layer costs per frame: measured with
  // 10,000 objects that all overlap, 150 runs panned at 36 ms a frame and 64 at 23 ms.
  const RUNS_MAX = 64;
  // An object over more squares of the index than this is looked at by everything instead.
  const CELLS_MAX = 16;
  // Where else an object is drawn: once, or (across the antimeridian) a whole world to either side as well.
  const ONE_WORLD = [0], THREE_WORLDS = [0, 1, -1];

  /* The zooms one plan is for: from two below the one on screen (`floor`) up to four above that. It is made at the
   * lowest of them, where a pixel covers the most ground, and what counts as no depth at all is a quarter of a pixel
   * at the highest. */
  const PLAN_ZOOMS = 6;
  function planView(zoom) {
    const floor = Math.floor(zoom) - 2;
    return planAt(floor);
  }

  const planAt = floor => ({ floor, px: kit.scale(floor), eps: 0.25 / kit.scale(floor + PLAN_ZOOMS) });

  // A pane of no more objects than this has its exact plan at once, if that does not take many questions.
  const SMALL = 500;
  // How many steps of geometry an exact plan made in idle time may take: half a second or so of them on a desktop.
  const IDLE_STEPS = 4e6;
  const highestOf = runs => runs.reduce((most, run) => (run > most ? run : most), 0);

  // Which layers an entry of the list below is drawn in: its ink says, or else what it is said to draw.
  const fillOf = it => (it.solo ? SLOT_IMAGE : it.ink ? it.ink.fill : it.parts ? fillSlot(it.parts) : NONE);
  const strokeOf = it => (it.solo ? NONE : it.ink ? (it.ink.edge ? NONE : it.ink.stroke) : it.parts ? strokeSlot(it.parts) : NONE);

  // The lowest and the highest layer of a run each of them draws in, and whether that is one and the same for all of
  // them (the grids, a pane of tracks, a pane of dots): one run then, in the order of its sort keys, and no question.
  function heightsOf(items, exact) {
    const n = items.length, low = new Float64Array(n), top = new Float64Array(n);
    let lowest = Infinity, highest = -Infinity;
    for (let i = 0; i < n; i++) {
      const f = fillOf(items[i]), s = exact && items[i].ink ? items[i].ink.stroke : strokeOf(items[i]);
      low[i] = f !== NONE ? f : s; top[i] = s !== NONE ? s : f;
      if (low[i] < lowest) lowest = low[i];
      if (top[i] > highest) highest = top[i];
    }
    return { low, top, one: n < 2 || lowest === highest };
  }

  // Every box (west, north, east, south), as wide as its ink is drawn, and the copies of the world to look in.
  function sidesOfAll(items, view) {
    const n = items.length, sides = new Float64Array(n * 4), pad = view ? 1 / view.px : 0;
    let shifts = ONE_WORLD;
    for (let i = 0; i < n; i++) {
      const it = items[i], box = view ? it.ink && it.ink.box : it.box;
      if (!box) { sides[4 * i] = NaN; continue; }
      const m = view ? (it.ink.reach + EDGE) * pad : 0;
      sides[4 * i] = box[0] - m; sides[4 * i + 1] = box[1] - m; sides[4 * i + 2] = box[2] + m; sides[4 * i + 3] = box[3] + m;
      if (view && (sides[4 * i] < 0 || sides[4 * i + 2] > 1)) shifts = THREE_WORLDS;
    }
    return { sides, shifts };
  }

  /* The run each object is in, 0 at the bottom.
   *   items: [{ ink, solo }] in draw order, or [{ box, parts, solo }] without a `view`: then two of them meet where
   *          their boxes do.
   *   view:  { px, eps } - the pixels to the width of the world the plan is made for, and what is no depth at all.
   *   limit: how many steps it may take at the most. Past them it gives up: `over`, and there is no answer.
   * go(steps) takes about that many more, and answers whether it is finished. `lost` is how many objects the cap on
   * the runs put lower than they belong. */
  function placing(items, view, limit) {
    const n = items.length, exact = !!view;
    const runs = new Int32Array(n);
    const { low, top, one } = heightsOf(items, exact);
    if (one) return { runs, lost: 0, over: false, go: () => true };

    const { sides, shifts } = sidesOfAll(items, view);
    const sizes = [], step = Math.max(1, Math.floor(n / 255));
    // The size most of them are about.
    for (let i = 0; i < n; i += step) if (sides[4 * i] === sides[4 * i]) sizes.push(Math.max(sides[4 * i + 2] - sides[4 * i], sides[4 * i + 3] - sides[4 * i + 1]));
    sizes.sort((p, q) => p - q);
    const cell = sizes[sizes.length >> 1] || sizes[sizes.length - 1] || 1;

    // The index: which of the objects so far lie over each square, one after another in `who` from first[square] on,
    // and the highest run there. The squares of every object are counted before any is put in.
    let size = 1024;
    while (size < n * 4) size *= 2;
    const mask = size - 1;
    const first = new Int32Array(size + 1), filled = new Int32Array(size), high = new Int32Array(size).fill(-1);
    const cellAt = (cx, cy) => (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & mask;
    const cells = new Int32Array(n * 4), isWide = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (sides[4 * i] !== sides[4 * i]) continue;
      const cx0 = Math.floor(sides[4 * i] / cell), cy0 = Math.floor(sides[4 * i + 1] / cell);
      const cx1 = Math.floor(sides[4 * i + 2] / cell), cy1 = Math.floor(sides[4 * i + 3] / cell);
      if (!((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= CELLS_MAX)) { isWide[i] = 1; continue; }
      cells[4 * i] = cx0; cells[4 * i + 1] = cy0; cells[4 * i + 2] = cx1; cells[4 * i + 3] = cy1;
      for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) first[cellAt(cx, cy) + 1]++;
    }
    for (let c = 0; c < size; c++) first[c + 1] += first[c];
    const who = new Int32Array(first[size]);
    const wide = [];
    let wideHigh = -1;
    const seen = new Int32Array(n).fill(-1);

    // What lies under one object is looked at from the highest run down: the first of it that lifts the object
    // settles where it goes, and nothing below that is looked at at all. The first few to come up are tried on the
    // spot: the index gives the last one drawn first, which is as often as not one of the highest, and with a run to
    // beat most of the rest need not even be sorted out.
    let j = 0, dx = 0, mark = 0, run = 0, tries = 0, peak = -1;
    let x0 = 0, y0 = 0, x1 = 0, y1 = 0;      // the box of the one being placed
    const byRun = [], after = new Int32Array(n);
    const rise = i => {
      const at = runs[i], sinks = top[i] > low[j];
      if (at < run || (at === run && !sinks)) return;
      let how = 0;
      if (!exact) how = boxesOverlap(items[i].box, items[j].box) ? 2 : 0;
      else how = meeting(items[i].ink, items[j].ink, dx, view.px, view.eps);
      const to = how === 0 ? -1 : sinks && how === 2 ? at + 1 : at;
      if (to > run) run = to;
    };
    const under = i => {
      work++;
      const at = runs[i];
      if (at < run || seen[i] === mark) return;
      seen[i] = mark;
      const p = 4 * i;
      if (sides[p + 2] + dx < x0 || sides[p] + dx > x1 || sides[p + 3] < y0 || sides[p + 1] > y1) return;
      if (tries < 4 && !run) { tries++; rise(i); return; }
      while (byRun.length <= at) byRun.push(-1);
      after[i] = byRun[at]; byRun[at] = i;
      if (at > peak) peak = at;
    };
    const settle = () => {
      for (let at = peak; at >= 0; at--) {
        if (at >= run) for (let i = byRun[at]; i >= 0 && run <= at; i = after[i]) rise(i);
        byRun[at] = -1;
      }
      peak = -1;
    };

    let most = RUNS_MAX - 1;                 // the highest run there may be
    const place = () => {
      x0 = sides[4 * j]; y0 = sides[4 * j + 1]; x1 = sides[4 * j + 2]; y1 = sides[4 * j + 3];
      if (x0 !== x0) return;                 // an object with no box is nowhere: it shares ground with nothing
      run = 0; tries = 0;
      for (let w = 0; w < shifts.length; w++) {
        dx = shifts[w]; mark = j * 3 + w;
        if (wideHigh >= run) for (let k = wide.length - 1; k >= 0; k--) under(wide[k]);
        if (isWide[j]) for (let i = j - 1; i >= 0; i--) under(i);
        else {
          const cx0 = Math.floor((x0 - dx) / cell), cx1 = Math.floor((x1 - dx) / cell);
          for (let cx = cx0; cx <= cx1; cx++) for (let cy = cells[4 * j + 1]; cy <= cells[4 * j + 3]; cy++) {
            const c = cellAt(cx, cy);
            if (high[c] >= run) for (let e = first[c] + filled[c] - 1; e >= first[c]; e--) under(who[e]);
          }
        }
        settle();
      }
      if (items[j].solo) most = Math.max(most, run) + 1;
      else if (run > most) { run = most; out.lost++; }
      runs[j] = run;
      if (isWide[j]) { wide.push(j); if (run > wideHigh) wideHigh = run; return; }
      for (let cx = cells[4 * j]; cx <= cells[4 * j + 2]; cx++) for (let cy = cells[4 * j + 1]; cy <= cells[4 * j + 3]; cy++) {
        const c = cellAt(cx, cy);
        who[first[c] + filled[c]++] = j;
        if (run > high[c]) high[c] = run;
      }
    };
    let spent = 0;
    const out = {
      runs, lost: 0, over: false,
      go(steps) {
        work = 0; enough = limit - spent;
        while (j < n && work < steps && work <= enough) { place(); j++; }
        out.over = work > enough;
        spent += work; enough = Infinity;
        return out.over || j >= n;
      }
    };
    return out;
  }
  // All of it at once, however long it takes.
  function runsOf(items, view) {
    const all = placing(items, view, Infinity);
    all.go(Infinity);
    return all.runs;
  }

  /* A run is cut wherever an object would come out under something of the run it is put over, going by their boxes
   * on the ground: a run is then a stretch of the list, and there are many more of them than need be. But it looks
   * no further back than the run at hand, and that holds this many objects at the most. `lost`: how many objects
   * the cap on the runs left in a run they should not share. */
  const RUN_MAX = 512;
  function plainRuns(items) {
    const n = items.length, runs = new Int32Array(n), { low, top, one } = heightsOf(items, false);
    if (one) return { runs, lost: 0 };
    let run = 0, from = -1, made = 0, high = 0, union = null, lost = 0;     // from: where the run at hand begins (-1: none)
    for (let j = 0; j < n; j++) {
      const box = items[j].box;
      // A picture ends the run it meets, and is drawn under the next one.
      if (items[j].solo) { if (from >= 0) run++; from = -1; runs[j] = run; made++; continue; }
      const full = from >= 0 && j - from >= RUN_MAX;
      let cut = from < 0 || full;
      if (!cut && box && low[j] < high && union && boxesOverlap(box, union)) {
        for (let i = from; i < j && !cut; i++) cut = !!items[i].box && top[i] > low[j] && boxesOverlap(box, items[i].box);
        if (cut && made >= RUNS_MAX) { cut = false; lost++; }
      }
      if (cut) { if (from >= 0) run++; from = j; made++; high = top[j]; union = null; }
      runs[j] = run;
      if (top[j] > high) high = top[j];
      if (!box) continue;
      if (!union) union = box.slice();
      else for (let k = 0; k < 2; k++) { if (box[k] < union[k]) union[k] = box[k]; if (box[k + 2] > union[k + 2]) union[k + 2] = box[k + 2]; }
    }
    return { runs, lost };
  }

  /* The runs after an edit, from those before it (`was`: { inks, runs, lost } for the same view). An object that is
   * neither changed nor moved past another in the list keeps its run; the changed ones go where they belong among
   * the rest; and what would then be under something it was put over is lifted, and what is over that in turn. Null:
   * there is too much to ask, or no room under the cap.
   * What an object leaves behind may be a run higher than it need be, which costs a layer and shows nowhere: the
   * whole plan is made again, in idle time, once there are more runs than it had. */
  function runsAfter(items, view, was) {
    const n = items.length, runs = new Int32Array(n), { low, top } = heightsOf(items, true);
    const changed = [];
    let last = -1, most = RUNS_MAX - 1;
    for (let j = 0; j < n; j++) {
      const ink = items[j].ink, k = ink ? ink.was : undefined;
      if (items[j].solo) most++;
      if (!ink) continue;
      if (k > last && was.inks[k] === ink) { runs[j] = was.runs[k]; last = k; } else { runs[j] = -1; changed.push(j); }
    }
    if (!changed.length) return runs;
    enough = 5000 + 25 * n; work = 0;
    const { sides, shifts } = sidesOfAll(items, view);
    // What `i`, the lower of the two, asks of `j`: the lowest run it may be in.
    const asks = (i, j) => {
      const at = runs[i], sinks = top[i] > low[j];
      let to = 0;
      for (const dx of shifts) {
        if (!(sides[4 * i + 2] + dx >= sides[4 * j] && sides[4 * i] + dx <= sides[4 * j + 2] && sides[4 * i + 3] >= sides[4 * j + 1] && sides[4 * i + 1] <= sides[4 * j + 3])) continue;
        const how = meeting(items[i].ink, items[j].ink, dx, view.px, view.eps);
        if (how) to = Math.max(to, sinks && how === 2 ? at + 1 : at);
      }
      return to;
    };
    const lifted = [];
    for (const c of changed) {
      if (sides[4 * c] !== sides[4 * c]) { runs[c] = 0; continue; }
      let run = 0;
      work += n >> 4;
      for (let i = c - 1; i >= 0 && work <= enough; i--) if (runs[i] > run || (runs[i] === run && top[i] > low[c])) run = Math.max(run, asks(i, c));
      runs[c] = run;
      lifted.push(c);
      while (lifted.length && work <= enough) {
        const i = lifted.pop();
        if (runs[i] > most) { if (!was.lost) work = Infinity; runs[i] = most; }
        const at = runs[i];
        work += n >> 4;
        for (let j = i + 1; j < n && work <= enough; j++) {
          if (runs[j] < 0 || runs[j] > at || (runs[j] === at && (at >= most || top[i] <= low[j]))) continue;
          const to = asks(i, j);
          if (to > runs[j]) { runs[j] = to; lifted.push(j); }
        }
      }
    }
    const over = work > enough;
    enough = Infinity;
    return over ? null : runs;
  }

  const RUNS_MANY = 24;
  /* The exact plan, or the one by boxes. That one:
   *   - where the exact one was not to be had;
   *   - where neither can keep to the cap (a pile of hundreds), unless the exact one is clearly the less wrong;
   *   - where the exact one takes many runs, and clearly more: from far out everything touches, by a pixel, and a pan
   *     would pay for every one of them on every frame. */
  function chosen(exact, items) {
    const many = exact.over ? 0 : highestOf(exact.runs) + 1;
    if (!exact.over && !exact.lost && many <= RUNS_MANY) return { exact: true, runs: exact.runs, lost: 0 };
    for (const it of items) if (!it.box && it.layer) it.box = boxOf(it.layer);
    const plain = plainRuns(items);
    const good = !exact.over && exact.lost * 2 <= plain.lost && many <= 1.5 * (highestOf(plain.runs) + 1);
    return good ? { exact: true, runs: exact.runs, lost: exact.lost } : { exact: false, runs: plain.runs, lost: plain.lost };
  }

  // What is built from it: one entry per run, bottom first, { items, slots, run } - the objects in it
  // and the layers it needs, bottom to top. A picture on the ground has a source of its own and so an entry of its
  // own (`solo`), under the rest of the run it is in. Drawn in that order, every object is over exactly the objects
  // it was put over, wherever they meet (apart from what the cap above gives up).
  function planRuns(items, at = runsOf(items)) {
    const runs = [], pictures = [];
    items.forEach((item, i) => {
      const n = at[i];
      while (runs.length <= n) { pictures.push([]); runs.push({ items: [], slots: [], run: runs.length }); }
      if (item.solo) { pictures[n].push({ items: [item], slots: [SLOT_IMAGE], run: n, solo: true }); return; }
      const run = runs[n], fill = fillOf(item), stroke = strokeOf(item);
      run.items.push(item);
      if (fill !== NONE && run.slots.indexOf(fill) < 0) run.slots.push(fill);
      if (stroke !== NONE && run.slots.indexOf(stroke) < 0) run.slots.push(stroke);
    });
    const out = [];
    runs.forEach((r, n) => {
      out.push(...pictures[n]);
      if (r.items.length) { r.slots.sort((p, q) => p - q); out.push(r); }
    });
    return out;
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
   * the pixel the engine draws at and costs nothing per vertex; turned or tilted it is the engine's own - or the
   * ground's, where that stands up (js/mapkit/terrain.js). */
  function askEngine(map, lng, lat) {
    if (map._ground) return map._ground.project({ lng, lat });
    const p = map.engine().project([lng, lat]);
    return point(p.x, p.y);
  }

  // `shift` is a whole world of longitude: the same ground in the copy east or west of this one, which is how an
  // object near the antimeridian is asked for where the view really draws it (see copyShifts).
  function screenOf(map, ll, look, shift) {
    if (shift) return screenOfLngLat(map, [ll.lng + shift, ll.lat], look);
    if (look && look.flat) return kit.project(ll, look.zoom)._round()._subtract(look.origin);
    if (map.getBearing() || map.getPitch()) {
      return askEngine(map, ll.lng, ll.lat);
    }
    return map.latLngToContainerPoint(ll);
  }
  // The same, for a place written the way GeoJSON writes one.
  function screenOfLngLat(map, c, look, shift) {
    if (shift) c = [c[0] + shift, c[1]];
    if (look && look.flat) return kit.project([c[1], c[0]], look.zoom)._round()._subtract(look.origin);
    if (map.getBearing() || map.getPitch()) {
      return askEngine(map, c[0], c[1]);
    }
    return map.latLngToContainerPoint([c[1], c[0]]);
  }

  /* What a tilted camera has behind it. A place back there still projects to a pixel, but a mirrored one: across the
   * screen and above the horizon. So a line or a ring that reaches behind the camera is cut off in front of it
   * before its points become pixels - which changes nothing to be seen, as the cut is always below the screen.
   *
   * Answers how far in front of the camera a place is, as a share of how far off the middle of the map is: linear
   * over the ground, so where a side passes a given depth is a plain proportion. Null: flat, nothing is behind. */
  function depthOf(map) {
    const pitch = map.getPitch() * DEG;
    if (!pitch) return null;
    const zoom = map.getZoom(), middle = kit.project(map._rawCenter(), zoom), bearing = map.getBearing() * DEG;
    const gl = map.engine(), fov = (gl.getVerticalFieldOfView ? gl.getVerticalFieldOfView() : FOV) * DEG;
    const away = 0.5 / Math.tan(fov / 2) * map.getSize().y;
    const ex = Math.sin(bearing) * Math.sin(pitch) / away, ey = -Math.cos(bearing) * Math.sin(pitch) / away;
    return p => 1 + (p.x - middle.x) * ex + (p.y - middle.y) * ey;
  }
  const FOV = 36.87;             // the engine's own, in degrees
  // The depth the cut is made at. The nearest ground on screen is at more than half the middle's, however far the
  // map can be tilted (js/mapkit/map.js, MAX_PITCH).
  const CUT_AT = 0.1;
  // Where a side from p to q (pixels of the world) at the depths `dp` and `dq` passes that depth.
  function cutPlace(p, q, dp, dq, zoom) {
    const t = (CUT_AT - dp) / (dq - dp);
    return kit.unproject(point(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t), zoom);
  }

  /* The sides of a path on screen, one after another: [{ a, b, i, j }], the two ends in pixels and which of the
   * places each is - or -1 for an end that is where the side was cut. `places` are { lat, lng }; a `closed` path has
   * a side from its last place back to its first. `at` turns a place into its pixel. */
  function sidesOf(map, places, closed, at) {
    const n = places.length, out = [], depth = depthOf(map), zoom = depth && map.getZoom();
    if (n < 2) return out;
    const world = depth && places.map(ll => kit.project(ll, zoom)), deep = depth && world.map(depth);
    const px = places.map((ll, i) => (!depth || deep[i] >= CUT_AT ? at(ll) : null));
    const cut = (i, j) => at(cutPlace(world[i], world[j], deep[i], deep[j], zoom));
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const j = (i + 1) % n, a = px[i], b = px[j];
      if (a || b) out.push({ a: a || cut(i, j), b: b || cut(i, j), i: a ? i : -1, j: b ? j : -1 });
    }
    return out;
  }

  /* What one look over a pane needs to know, worked out once for the whole look instead of once per object: where
   * the view's top-left corner is in the pixels of the world, and where the copies of the world fall. Flat and
   * north-up that is all a place needs to become a pixel, and it is the same arithmetic the map itself does
   * (js/mapkit/map.js, latLngToContainerPoint) - the same answer, without asking the map for its origin, its size
   * and its zoom again for every object. A turned or tilted camera has no such shortcut: there the look carries
   * nothing and every place goes through the engine, exactly as before. */
  function lookAt(map) {
    const touch = kit.Browser.touch ? TOUCH_PAD : 0;
    if (map.getBearing() || map.getPitch()) return { flat: false, depth: depthOf(map), copies: ONE_COPY, shifts: copyShifts(map), touch };
    return { flat: true, depth: null, zoom: map.getZoom(), origin: map.getPixelOrigin(), copies: worldCopies(map), shifts: NO_SHIFTS, touch };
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
  /* The same for one object. One whose own longitudes run past the antimeridian (a line drawn across it from 179.9
   * to 180.6) is drawn a world away from where they put it in any view this side of the line, whether or not that
   * view reaches it: such a one is asked for in every copy that is in the view. */
  function shiftsOf(layer, map, look) {
    const usual = look ? (look.shifts || NO_SHIFTS) : copyShifts(map);
    if (look ? look.flat : !(map.getBearing() || map.getPitch())) return usual;
    const at = layer.getLatLng && !(layer instanceof Circle) ? layer.getLatLng() : null;
    const box = at ? null : boxOf(layer), west = at ? at.lng : box ? box[0] : 0, east = at ? at.lng : box ? box[2] : 0;
    if (west >= -180 && east <= 180) return usual;
    const b = map.getBounds(), out = [];
    if (!b || !b.isValid()) return usual;
    // (the engine draws nothing further than a world away from the one a place is in)
    for (let k = Math.max(-3, Math.ceil((b.getWest() - east) / 360)); k <= Math.min(3, Math.floor((b.getEast() - west) / 360)); k++) if (k) out.push(360 * k);
    return out;
  }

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
   * below reads, which is the click tolerance that pane wants. (The name is the previous library's, like
   * every other the app has kept.) */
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

  // A path on standing ground goes up and down between its places: it is asked for at least every so many pixels of
  // the map, straight as the map has it.
  const LAID = 12;
  const mercator = (map, c, shift) => kit.project([c[1], c[0] + (shift || 0)], map.getZoom());
  function laidOut(map, coords) {
    const out = [], zoom = map.getZoom();
    let was = null;
    for (const c of coords) {
      const p = mercator(map, c), n = was ? Math.min(64, Math.ceil(was.distanceTo(p) / LAID)) : 1;
      for (let i = 1; i < n; i++) { const ll = kit.unproject(point(was.x + (p.x - was.x) * i / n, was.y + (p.y - was.y) * i / n), zoom); out.push([ll.lng, ll.lat]); }
      out.push(c);
      was = p;
    }
    return out;
  }
  /* What is under a pixel of standing ground is the ground's own answer, asked once per look and pixel: whether that
   * place is inside a shape needs no pixel of the shape at all, and nothing behind a ridge is ever hit by it. */
  function placeUnder(map, p, look) {
    if (look && look.under && look.under.x === p.x && look.under.y === p.y) return look.under.at;
    const at = kit.project(map.fromScreen(p), map.getZoom());
    if (look) look.under = { x: p.x, y: p.y, at };
    return at;
  }
  // The rings and lines of an object on the map's own plane.
  function partsOnMap(layer, map, shift) {
    const g = geometryFor(layer), lay = coords => coords.map(c => mercator(map, c, shift));
    if (!g) return [];
    if (g.type === 'MultiPolygon') return g.coordinates.reduce((all, rings) => all.concat(rings.map(lay)), []);
    return g.type === 'LineString' ? [lay(g.coordinates)] : g.type === 'Polygon' || g.type === 'MultiLineString' ? g.coordinates.map(lay) : [];
  }
  const IN_SIGHT = 24; // pixels of the map between the ground met and the thing itself that are still the same place

  // One ring or line of GeoJSON places, in pixels, added to `out`: whole, but for what a tilted camera has behind it.
  // What is left of a ring is one ring still, closed along the cut; what is left of a line can be several.
  function pathOnScreen(map, coords, look, shift, out, ring) {
    if (!coords.length) return;
    if (map._ground) coords = laidOut(map, coords);
    const depth = look ? look.depth : depthOf(map), at = c => screenOfLngLat(map, c, look, shift);
    if (!depth) { out.push(coords.map(at)); return; }
    const zoom = map.getZoom();
    let part = [], before = null, was = 0;
    for (const c of coords) {
      const p = kit.project([c[1], c[0] + (shift || 0)], zoom), deep = depth(p);
      if (before && (deep >= CUT_AT) !== (was >= CUT_AT)) {
        const ll = cutPlace(before, p, was, deep, zoom);
        part.push(screenOfLngLat(map, [ll.lng, ll.lat], look));
        if (deep < CUT_AT && !ring) { out.push(part); part = []; }
      }
      if (deep >= CUT_AT) part.push(at(c));
      before = p; was = deep;
    }
    if (!part.length) return;
    if (ring && part[0] !== part[part.length - 1]) part.push(part[0]);
    out.push(part);
  }

  // Every ring and every line of the object, in pixels on screen - from the very geometry the engine was given, so
  // that what a click is tested against and what is drawn can never be two different shapes.
  function partsOf(layer, map, look, shift) {
    const g = geometryFor(layer);
    const out = [];
    if (!g) return out;
    const push = coords => pathOnScreen(map, coords, look, shift, out);
    const ring = coords => pathOnScreen(map, coords, look, shift, out, true);
    if (g.type === 'Polygon') g.coordinates.forEach(ring);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(rings => rings.forEach(ring));
    else if (g.type === 'LineString') push(g.coordinates);
    else if (g.type === 'MultiLineString') g.coordinates.forEach(push);
    return out;
  }

  const midway = (a, b) => point((a.x + b.x) / 2, (a.y + b.y) / 2);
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
  function imageCorners(layer, map, look, shift) {
    const places = groundCorners(layer);
    return places ? ringOnScreen(map, places.map(ll => [ll.lng, ll.lat]), look, shift) : null;
  }
  // A ring of a few corners, in pixels. Null where all of it is behind the camera.
  function ringOnScreen(map, coords, look, shift) {
    const out = [];
    pathOnScreen(map, coords.concat([coords[0]]), look, shift, out, true);
    return out[0] || null;
  }

  const EVERYWHERE = new Bounds(point(-1e7, -1e7), point(1e7, 1e7)); // (partly behind the camera: only its own ink can tell)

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
        const corners = imageCorners(layer, map, look, shift);
        if (!corners) return null;
        const b = new Bounds();
        for (const c of corners) b.extend(c);
        return b.pad(clickPad(layer, look));
      }
      const box = boxOf(layer);
      if (!box) return null;
      const b = new Bounds();
      if (map._ground) {                        // from the lowest ground in the view to the highest: a hill in the box is in it
        const depth = look ? look.depth : depthOf(map);
        for (const c of [[box[0], box[3]], [box[2], box[3]], [box[2], box[1]], [box[0], box[1]]]) {
          if (depth && depth(mercator(map, c, shift)) < CUT_AT) return EVERYWHERE;
          for (const p of map._ground.reach({ lng: c[0] + (shift || 0), lat: c[1] })) b.extend(p);
        }
        return b.pad(clickPad(layer, look));
      }
      if (look && !look.depth) {               // the usual case, and asked of every object there is
        b.extend(screenOfLngLat(map, [box[0], box[3]], look, shift));
        b.extend(screenOfLngLat(map, [box[2], box[3]], look, shift));
        b.extend(screenOfLngLat(map, [box[2], box[1]], look, shift));
        b.extend(screenOfLngLat(map, [box[0], box[1]], look, shift));
      } else {
        const corners = ringOnScreen(map, [[box[0], box[3]], [box[2], box[3]], [box[2], box[1]], [box[0], box[1]]], look, shift);
        if (!corners) return null;
        for (const c of corners) b.extend(c);
      }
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
      for (const shift of shiftsOf(layer, map, look)) if (this._hitAt(layer, map, here, look, shift)) return true;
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
          if (box.contains(q)) return !map._ground || map.inSight(layer.getLatLng(), IN_SIGHT);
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
          if (ex * ex + ey * ey <= r * r) return !map._ground || map.inSight(layer.getLatLng(), IN_SIGHT);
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
      for (const shift of [0].concat(shiftsOf(layer, map, look))) {
        const box = this.box(layer, look, shift);
        if (!box) continue;
        for (const dx of copiesOf(map, look)) {
          const q = dx ? point(here.x - dx, here.y) : here;
          if (!box.contains(q)) continue;
          if (map._ground ? insideParts(partsOnMap(layer, map, shift), placeUnder(map, q, look)) : insideParts(partsOf(layer, map, look, shift), q)) return true;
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
      if (layer instanceof ImageOverlay) { const c = imageCorners(layer, map, look, shift); return !!c && insideParts([c], p); }
      // hitStroke: a shape that is filled to look at but is only hit near its own ink, so that the objects it covers
      // stay within reach of a click (live TAK draws the shapes of other devices over the user's own, js/tak.js).
      const area = layer.options.fill && layer.options.hitStroke !== true;
      if (map._ground && area && insideParts(partsOnMap(layer, map, shift), placeUnder(map, p, look))) return true;
      const parts = partsOf(layer, map, look, shift);
      if (!parts.length) return false;
      // A filled shape is hit anywhere inside it; an unfilled one, and a line, only near their own ink. (A ring
      // comes back closed, so walking its points walks its closing side too.)
      if (area && !map._ground && insideParts(parts, p)) return true;
      if (layer.options.stroke === false) return false;
      const pad = clickPad(layer, look), sq = pad * pad;
      for (const part of parts) {
        for (let i = 1; i < part.length; i++) {
          if (sqToSegment(p, part[i - 1], part[i]) <= sq && (!map._ground || this._lineInSight(layer, map, shift, midway(part[i - 1], part[i])))) return true;
        }
      }
      return false;
    },
    // Whether the ground seen where a stretch of a line is drawn is the line's own, or a ridge in front of it.
    _lineInSight(layer, map, shift, at) {
      const met = kit.project(map.fromScreen(at), map.getZoom()), near = IN_SIGHT * IN_SIGHT;
      return partsOnMap(layer, map, shift).some(part => part.some((q, i) => i > 0 && sqToSegment(met, part[i - 1], q) <= near));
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
    this.fading = new Set();      // and the panes the engine is still to be told it of
    this.hoverFrame = 0;
    this.pointerAt = null;         // the last pointer event, for working the hover out again after a move
    this.hlDirty = false;
    this.hlUp = false;
    this.waits = false;            // for the engine's style, to draw what has changed without one
    this._flushOnceUp();
    map.onPointer((type, e) => this._pointer(type, e));
    // The map arriving somewhere moves what is under the pointer without the pointer moving: whatever was hovered
    // is let go of properly, and what is under it now is worked out again. A zoom also changes how large a picture
    // on the ground is drawn, which is the size it is rasterized at.
    // ("metadata" comes before the tiles are told of the new data, and still calls the source loaded.)
    this.gl.on('sourcedata', e => { if (e.isSourceLoaded && e.sourceDataType !== 'metadata') this._dropSpent(e.sourceId); });
    this.gl.on('idle', () => this._dropSpent());     // (a tile that failed says so in another way)
    map.on('moveend', () => {
      this._thinkSoon();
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
      if (!pane) this.panes.set(name, pane = { name, objs: [], sorted: null, runs: [], on: [], images: new Set(), plan: null, rev: 0, sig: '', z: this._paneZ(name) });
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
      layer._drawRun = undefined;
      // The object the pointer was over is going: it is let go of properly, so the hand cursor goes with it.
      if (this.hover === layer) this._setHover(null, this.pointerAt || {});
      if (layer._drawHl) { layer._drawHl = null; this.hlDirty = true; }
      this.touch(pane.name);
    },
    // An object's geometry or style has changed: its pane is rebuilt on the next frame, once, however many objects
    // changed in between.
    touch(name) {
      const pane = this.panes.get(name);
      if (pane) pane.rev++;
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
      if (!this.map.styleReady()) { this._flushOnceUp(); return; }
      if (this.frame) return;
      const run = () => { this.frame = 0; this.flush(); };
      this.frame = window.requestAnimationFrame ? window.requestAnimationFrame(run) : setTimeout(run, 16);
    },

    // No style, as the map starts and while its graphics context is lost: nothing is told to the engine. What
    // changes is noted as ever (dirty), and drawn in one go as it stands when the style is there.
    _flushOnceUp() {
      if (this.waits) return;
      this.waits = true;
      this.map.whenStyleReady(() => { this.waits = false; this.flush(); });
    },

    /* ----- the frame ----- */

    /* The frame. What is to be drawn is taken off the list before any of it is drawn, and each pane is drawn inside
     * its own guard: a pane the map cannot draw - a bug here, an object the engine refuses - loses that pane and
     * nothing else. Left on the list it would be tried again on every frame for ever, and every pane behind it in
     * the list would never be drawn at all, so a map that met one bad object would stop drawing altogether. */
    flush() {
      if (!this.map.styleReady()) { this._flushOnceUp(); return; }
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
      if (todo.length) { this._forgetUnusedPictures(); this._thinkSoon(); }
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
      if (this.fading.has(name)) return this;       // it waits for the engine's style already
      this.fading.add(name);
      this.map.whenStyleReady(() => {
        this.fading.delete(name);
        const pane = this.panes.get(name);
        if (!pane) return;                          // nothing drawn there yet: it is read when something is
        for (const spec of pane.on) {
          const made = this._layerSpec('mb-d-' + name, spec, this.paneOpacity(name));
          if (!made.paint) continue;
          for (const key in made.paint) { if (this.gl.getLayer(made.id)) this.gl.setPaintProperty(made.id, key, made.paint[key]); }
        }
      });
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
    _planOf(pane, { items, runs: at }) {
      const groups = planRuns(items, at);
      const features = [];
      const runs = [];
      let patterns = false;
      for (const group of groups) {
        const n = group.run;
        if (group.solo) { runs.push(this._imageRun(pane, group.items[0].layer, n)); group.items[0].layer._drawRun = n; continue; }
        let hasOffset = false;
        for (const item of group.items) {
          const feature = featureFor(item.layer);
          if (!feature) continue;
          const props = feature.properties;
          props.i = item.index;
          props.run = n;
          features.push(feature);
          item.layer._drawRun = n;      // for a test to read (js/testhooks.js), and to see whether a plan changed
          if (props.lo) hasOffset = true;
          if (props.pat) patterns = true;
        }
        // In the order the planner counted on (SLOT_*).
        const id = 'mb-d-' + pane.name + '-' + n;
        const layers = group.slots.map(slot => {
          const own = ownDashes.get(slot), kind = own ? 'dash' : SLOT_NAMES[slot];
          return { id: id + '-' + (own ? own.name : kind), kind, run: n, slot, off: hasOffset && (kind === 'line' || kind === 'dash') };
        });
        runs.push({ kind: 'geo', layers, sig: n + ':' + layers.map(l => l.slot + (l.off ? '+o' : '')).join(',') });
      }
      // The markers the engine draws for this pane, as one last run over everything else in it - which is where
      // they sat when they were elements over the pane's own canvas.
      const sym = this._symbols(pane, features);
      if (sym) runs.push(sym);
      // Every pattern the pane asks for, registered with the engine, and each feature told what its tile is called
      // there. Done as the plan is made, so it holds whether the layers are built afresh or only the data replaced.
      if (patterns) this._needPatterns(features);
      return { runs, source: 'mb-d-' + pane.name, data: { type: 'FeatureCollection', features } };
    },

    // What the planner is given: the pane's objects in order. The markers the engine draws are not part of it: they
    // are one run of their own, over the rest of the pane (see _symbols).
    _itemsOf(pane) {
      return this._objsOf(pane).filter(l => !l._sunk)
        .map((layer, index) => ({ layer, index, solo: layer instanceof ImageOverlay, parts: drawParts(layer), ink: null, box: null }));
    },
    // The ink of these, taken from the plan at hand where it is known already (see inkOf).
    _inks(items, plan, from, to) {
      const known = (plan && plan.inks) || [];
      let next = 0;
      for (let i = from; i < to; i++) {
        const it = items[i];
        it.ink = it.solo ? pictureInk(it.layer) : inkOf(it.layer, known, next);
        if (it.ink && known[it.ink.was] === it.ink) next = it.ink.was + 1;
      }
    },

    /* The runs of a pane while somebody waits for them: after an edit, in every frame of a drag, as a project opens.
     * It asks a bounded number of questions, and goes by boxes past them. A pane whose plan is not the best there is
     * to be had is `loose`, and has it made again as soon as there is time (_think). */
    _quick(pane) {
      const items = this._itemsOf(pane), n = items.length, was = pane.plan, { floor } = planView(this.map.getZoom());
      const done = (runs, how) => ({ items, runs, plan: Object.assign({ exact: true, one: false, floor, n, lost: 0, loose: false, gaveUp: null, inks: null }, how) });
      const heights = heightsOf(items, false);
      // (shapes with no stroke have edges to think of, see ink.edge)
      if (heights.one && !(heights.low[0] <= SLOT_PATTERN)) return done(new Int32Array(n), { one: true });
      if (was && was.exact && !was.one) {
        this._inks(items, was, 0, n);
        const runs = runsAfter(items, planAt(was.floor), was);
        if (runs) return done(runs, { gaveUp: was.gaveUp, floor: was.floor, lost: was.lost, most: was.most, loose: was.loose || highestOf(runs) > was.most });
      }
      const gaveUp = this._gaveUp(was, floor, n);
      let how = { over: true };
      if (n <= SMALL && !gaveUp) {
        this._inks(items, was, 0, n);
        how = placing(items, planAt(floor), 20000 + 100 * n);
        how.go(Infinity);
      }
      const { exact, runs, lost } = chosen(how, items);
      return done(runs, exact ? { lost, most: highestOf(runs), gaveUp: was && was.gaveUp } : { exact: false, gaveUp, loose: !gaveUp });
    },

    // Whether the exact plan was asked for before, at this zoom or closer in, and was not to be had: from further out
    // there is more to ask, not less, so it is asked for again only closer in, or with a good part of the pane gone.
    _gaveUp(plan, floor, n) {
      const at = plan && plan.gaveUp;
      return at && floor <= at.floor && n > at.n * 0.75 ? at : null;
    },
    // Whether there may be a better plan for this pane: its own is a makeshift, or for other zooms than the one the
    // map is at (a stroke covers more ground from further out, and more of the objects touch).
    _wants(pane) {
      const plan = pane.plan, floor = planView(this.map.getZoom()).floor;
      if (!plan || plan.one || !plan.n || this.dirty.has(pane.name) || pane.failed === pane.rev) return false;
      return plan.exact ? plan.loose || floor + 2 < plan.floor || floor + 2 >= plan.floor + PLAN_ZOOMS : !this._gaveUp(plan, floor, plan.n);
    },

    /* The exact plan of a pane, made in idle time: not while the map moves or one edit follows another, some
     * milliseconds at a time, and left where anything has changed in the meantime. The plan at hand is drawn until then: made for
     * other zooms, all it can have wrong is which of two strokes is over the other that touch only from here. Where
     * the new one comes out the same nothing is sent. */
    _thinkSoon() {
      clearTimeout(this.thinking);
      if (Array.from(this.panes.values()).some(p => this._wants(p))) this.thinking = setTimeout(() => this._whenIdle(), 250);
    },
    _whenIdle() {
      if (this.waiting) return;
      this.waiting = true;
      const go = time => { this.waiting = false; this._think(time); };
      if (window.requestIdleCallback) window.requestIdleCallback(go, { timeout: 1000 });
      else setTimeout(() => { const from = Date.now(); go({ timeRemaining: () => 8 - (Date.now() - from) }); }, 16);
    },
    _think(time) {
      if (this.gl.isMoving()) return;                      // (it is asked for again when the map has arrived)
      if (!this.map.styleReady()) { this.map.whenStyleReady(() => this._thinkSoon()); return; }
      const pane = Array.from(this.panes.values()).find(p => this._wants(p));
      const { floor } = planView(this.map.getZoom());
      let job = this.job;
      if (!pane || (job && (job.pane !== pane || job.rev !== pane.rev || job.floor !== floor))) {
        this.job = null;
        this._thinkSoon();
        return;
      }
      if (!job) job = this.job = { pane, rev: pane.rev, floor, items: this._itemsOf(pane), at: 0, placing: null };
      const n = job.items.length;
      try {
        do {
          if (job.at < n) { this._inks(job.items, null, job.at, Math.min(n, job.at + 50)); job.at += 50; }
          else if (!job.placing) job.placing = this._gaveUp(pane.plan, floor, n) ? { over: true, go: () => true } : placing(job.items, planAt(floor), IDLE_STEPS);
          else if (job.placing.go(10000)) { this.job = null; this._thought(job); break; }
        } while (time.timeRemaining() > 3);
      } catch (e) {                                        // not again before something in the pane has changed
        this.job = null;
        pane.failed = pane.rev;
        this._couldNotDraw(pane.name, e);
      }
      this._whenIdle();
    },
    _thought({ pane, floor, items, placing: how }) {
      const n = items.length, { exact, runs, lost } = chosen(how, items);
      const gaveUp = exact ? pane.plan.gaveUp : this._gaveUp(pane.plan, floor, n) || { floor, n };
      const plan = { exact, one: false, floor, n, lost, most: highestOf(runs), loose: false, gaveUp, inks: null };
      if (items.every((it, i) => it.layer._drawRun === runs[i])) this._keepPlan(pane, { items, runs, plan });
      else this._applyPane(pane.name, { items, runs, plan });
    },
    // The plan a pane is drawn by, with what the next one needs to know of it.
    _keepPlan(pane, { items, runs, plan }) {
      pane.plan = plan;
      if (!plan.exact || plan.one) return;
      plan.runs = runs;
      plan.inks = items.map(it => it.ink);
      plan.inks.forEach((ink, i) => { if (ink) ink.was = i; });
    },

    /* The pane's markers, as point features of the one source the pane already has.
     *
     * Each carries the name of its picture, how far that picture's corner sits from the marker's place, and how
     * see-through it is; the engine draws them with one symbol layer, above everything else of the pane. A marker
     * whose picture is not ready yet is left out and the pane is drawn again when it arrives.
     *
     * The same label in two copies of the world is sent once: js/mgrs.js hands out one label per copy, and the
     * engine draws every copy of what it is given by itself. */
    _symbols(pane, features) {
      if (!kit.pictures) return null;
      const paneKey = pane.name + '\u0000' + kit.stamp(this.map);
      const markers = this._objsOf(pane).filter(l => l._sunk);
      if (!markers.length) { kit.pictures.inUse(paneKey, null); return null; }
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
        marker._drawRun = SYMBOLS_RUN;
        if (seen.has(key)) continue;
        seen.add(key);
        features.push({
          type: 'Feature', id: kit.stamp(marker),
          geometry: { type: 'Point', coordinates: [lng, ll.lat] },
          properties: { k: 'sym', run: SYMBOLS_RUN, i, img: rec.id, off: rec.offset, op: num(marker.options.opacity, 1) }
        });
        any = true;
      }
      kit.pictures.inUse(paneKey, using);
      if (!any) return null;
      return { kind: 'geo', layers: [{ id: 'mb-d-' + pane.name + '-sym', kind: 'sym', run: SYMBOLS_RUN, slot: SLOT_DOT }], sig: 'sym' };
    },

    /* A picture on the ground: the engine's own image source, laid on the four corners it is drawn between.
     *
     * Its source, its layer and the mark it leaves in the pane's signature are all the object's own and none of
     * them is where it sits in the pane. The source so that an object added below it does not make the engine load
     * and decode the picture again; the layer so that a layer can never be left pointing at another picture's
     * source; and the signature so that a pane holding other pictures, or the same ones in another order, is built
     * afresh instead of being taken for the one that is already there - an undo rebuilds every object of a project,
     * so after one the pictures are different objects at the same places. */
    _imageRun(pane, layer, n) {
      const id = 'mb-i-' + kit.stamp(layer);
      const corners = groundCorners(layer);
      return {
        kind: 'image', id, layer,
        url: imageAddress(layer.getUrl(), this._pictureSize(layer)),
        coordinates: corners ? corners.map(ll => [ll.lng, ll.lat]) : null,
        opacity: num(layer.options.opacity, 1),
        layers: [{ id: id + '-img', kind: 'img', run: n, slot: SLOT_IMAGE }],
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

    _applyPane(name, made) {
      const pane = this.panes.get(name);
      if (!pane) return;
      if (!made) made = this._quick(pane);
      const plan = this._planOf(pane, made);
      this._keepPlan(pane, made);
      const sig = plan.runs.map(r => r.kind + '[' + r.sig + ']').join('|');
      if (sig === pane.sig) { this._update(pane, plan); return; }
      // A change that does not finish leaves the pane half on the engine, and the signature would say it was whole:
      // every later change would then take the "only the data changed" road and draw into layers that are not
      // there, so the pane would stay empty until its signature happened to change. What was half built comes off
      // and the signature goes with it, which is what makes the next change to this pane build it again.
      try { this._rebuild(pane, plan); } catch (e) { this._teardown(pane); throw e; }
      pane.sig = sig;
    },

    /* A pane whose layers are to be others: only the ones that differ are taken off or added. A layer of the pane's
     * own source is the same layer wherever its name is the same, and names come in the order they are drawn in; a
     * picture's is, too, and stays only where it follows the same layer as before. Everything else goes on being
     * drawn while the change is made, so an edit that needs one layer more does not blank the pane.
     *
     * The engine cuts the new data up in a worker, and goes on drawing the old until that is done. So a layer the
     * plan has no more use for stays in its place until then (_dropSpent): what it draws of the old data would be
     * gone for some frames otherwise. */
    _rebuild(pane, plan) {
      const keyOf = l => l.id + (l.off ? '+o' : '');
      const spent = new Map();
      if (plan.data.features.length) for (const l of pane.on) if (l.kind !== 'img') spent.set(l.id, l);
      for (const run of plan.runs) for (const l of run.layers) spent.delete(l.id);
      // Bottom first: the layers of the plan, and each spent one where its run and its kind put it.
      const all = [], left = Array.from(spent.values());
      for (const run of plan.runs) for (const l of run.layers) {
        while (left.length && (left[0].run - l.run || left[0].slot - l.slot) < 0) all.push(left.shift());
        all.push(Object.assign(l, { of: run }));
      }
      all.push(...left);

      const was = new Map();
      let last = '';
      for (const l of pane.on) { was.set(keyOf(l), last); last = keyOf(l); }
      const keep = new Set(), keptBefore = { '': true };
      last = '';
      for (const l of all) {
        const key = keyOf(l), stays = was.has(key) && (l.kind !== 'img' || (was.get(key) === last && keptBefore[last]));
        if (stays) keep.add(l.id);
        keptBefore[key] = stays;
        last = key;
      }
      for (const l of pane.on) if (!keep.has(l.id)) this.map.removeEngineLayer(l.id);

      // The pictures no longer wanted, and the pane's source where nothing is left to draw from it.
      const wanted = new Set(plan.runs.filter(r => r.kind === 'image').map(r => r.id));
      for (const id of Array.from(pane.images || [])) if (!wanted.has(id)) this._dropPicture(pane, id);
      const src = this.gl.getSource(plan.source);
      if (src && !plan.data.features.length) this.gl.removeSource(plan.source);
      else if (!src && plan.data.features.length) this.gl.addSource(plan.source, SOURCE_OPTIONS(plan.data));

      // From the top down, each new layer under the one that comes after it.
      const had = new Map();
      for (const run of pane.runs) if (run.kind === 'image') had.set(run.id, run);
      pane.runs = plan.runs;
      pane.on = all;
      let before = this._beforeOf(pane);
      for (let k = all.length - 1; k >= 0; k--) {
        const l = all[k], run = l.of;
        if (l.kind === 'img' && !this._placePicture(pane, run, had.get(run.id))) continue;
        if (!keep.has(l.id)) {
          this.map.addEngineLayer(l.kind === 'img' ? {
            id: l.id, type: 'raster', source: run.id,
            paint: { 'raster-opacity': run.opacity, 'raster-fade-duration': 0 }
          } : this._layerSpec(plan.source, l, this.paneOpacity(pane.name)), 'draw', before);
        }
        before = l.id;
      }
      pane.spent = spent;
      if (src && plan.data.features.length) src.setData(plan.data);
    },

    // The data of a source is in, wherever the map shows it: the layers kept only for the data before it go.
    _dropSpent(source) {
      if (!this.map.styleReady()) return;
      for (const pane of this.panes.values()) {
        if (!pane.spent || !pane.spent.size || (source && source !== 'mb-d-' + pane.name)) continue;
        for (const id of pane.spent.keys()) this.map.removeEngineLayer(id);
        pane.on = pane.on.filter(l => !pane.spent.has(l.id));
        pane.spent = null;
      }
    },

    // A picture's own source, where the plan says and holding what it says. False: it has no place on the ground.
    _placePicture(pane, run, had) {
      if (!run.coordinates) return false;
      const src = this.gl.getSource(run.id);
      if (!src) this.gl.addSource(run.id, { type: 'image', url: run.url, coordinates: run.coordinates });
      // Only a different picture, or the same one wanted at a different size, is loaded again.
      else if (had && had.url !== run.url) src.updateImage({ url: run.url, coordinates: run.coordinates });
      else src.setCoordinates(run.coordinates);
      pane.images = pane.images || new Set();
      pane.images.add(run.id);
      if (had && had.opacity !== run.opacity && this.gl.getLayer(run.layers[0].id)) this.gl.setPaintProperty(run.layers[0].id, 'raster-opacity', run.opacity);
      return true;
    },
    _dropPicture(pane, id) {
      if (this.gl.getSource(id)) this.gl.removeSource(id);
      pane.images.delete(id);
    },

    // A pane whose layers are already right: only what they draw changes. A picture is looked up by the object it
    // belongs to and never by where it sits in the pane, so nothing of one picture can be told to another.
    _update(pane, plan) {
      const src = this.gl.getSource(plan.source);
      if (src) src.setData(plan.data);
      const was = new Map();
      for (const run of pane.runs) if (run.kind === 'image') was.set(run.id, run);
      for (const run of plan.runs) if (run.kind === 'image' && was.has(run.id)) this._placePicture(pane, run, was.get(run.id));
      pane.runs = plan.runs;
    },

    // Everything of this pane off the engine: its layers, every picture it ever put there, and its source.
    _teardown(pane) {
      for (const l of pane.on) this.map.removeEngineLayer(l.id);
      for (const id of Array.from(pane.images || [])) this._dropPicture(pane, id);
      const src = 'mb-d-' + pane.name;
      if (this.gl.getSource(src)) this.gl.removeSource(src);
      pane.runs = [];
      pane.on = [];
      pane.plan = null;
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
        for (const l of other.on) if (this.gl.getLayer(l.id)) return l.id;
      }
      return undefined;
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
      const paint = {
        'line-color': ['to-color', ['get', 'c']],
        'line-opacity': dim(['get', 'o']),
        'line-width': ['get', 'w']
      };
      const own = ownDashes.get(spec.slot);
      if (spec.kind === 'dash') paint['line-dasharray'] = own ? own.array : ['array', 'number', ['get', 'da']];
      // Only where a run really holds an offset stroke: a layer that asks for none is one expression less to read.
      if (spec.off) paint['line-offset'] = ['get', 'lo'];
      const layout = { 'line-cap': own ? own.cap : ['get', 'cap'], 'line-join': ['get', 'jn'], 'line-sort-key': ['get', 'i'] };
      // A stroke drawn beside its line (a chart band) runs outside the corner it turns, and a mitered corner
      // sharper than a right angle would run a long spike out of it. Past twice the width the corner is cut off
      // instead, which is what a chart band's corner looks like on paper.
      if (spec.off) layout['line-miter-limit'] = 2;
      return Object.assign(base, {
        type: 'line',
        filter: mine([['==', ['get', 'st'], 1], ['==', ['get', 'ds'], spec.slot], ['!=', ['get', 'k'], 'dot']]),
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
      const ready = !!(b && gl && this.styleReady() && gl.hasImage && kit.pictures && gl.hasImage(pictureIdOf(this, marker)));
      const shown = !!(box && ready && box.x + box.width > 0 && box.y + box.height > 0 && box.x < size.x && box.y < size.y);
      return { by: 'engine', box, shown };
    },

    // What the engine is really drawing for a picture on the ground: the layer, the source that layer draws from,
    // where its corners are, how see-through it is, and where in the stack it sits. Null where it draws none.
    drawnPictureOf(layer) {
      if (!layer) return null;
      const pane = this.drawing().panes.get(layer._drawPane || layer.options.pane || 'overlayPane');
      const run = pane && pane.runs.find(r => r.kind === 'image' && r.layer === layer);
      const id = run && run.layers[0].id, spec = id && this.styleReady() && this.engine().getLayer(id);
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
    /* The sides of a path as the screen shows them: [{ a, b, i, j }], both ends in the pixels toScreen answers in
     * (unrounded), and which of `places` each end is. What a tilted camera has behind it is cut off, where toScreen
     * would answer with a pixel mirrored above the horizon: an end that is such a cut has -1 for its index, and a
     * side that is all behind is left out. `closed`: with a side from the last place back to the first. */
    screenSides(places, closed) { return sidesOf(this, places, closed, ll => this.toScreen(ll)); },
    // Which run of its pane an object is drawn in (null: it is not drawn). Objects of one run share a set of
    // layers, so where two of them must not be drawn in that set's order, they are in different runs.
    drawRunOf(layer) {
      if (!layer) return null;
      return layer._drawRun === undefined ? null : layer._drawRun;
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
  kit.draw = { geometryOf, boxOf, propsOf, drawParts, planRuns, dashOf, circleRing, groundCorners, patternId, lookAt, copyShifts,
    imageAddress, pictureStep, worldCopies, runsOf, inkOf, pictureInk, planView, runsAfter, plainRuns, placing, meeting, RUNS_MAX, RUN_MAX, PLAN_ZOOMS };
})(window.MB);
