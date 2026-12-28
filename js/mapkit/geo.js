/* GenGIS map kit - the value types: a point on the ground, a box of ground, a point in pixels, and the arithmetic
 * between them.
 *
 * These are the shapes the app passes around everywhere (MB.kit.latLng, latLngBounds, point), written to behave as
 * the current library's do down to the formula, because the app's code - and every project file, offline area and
 * fixture ever saved - was written against them:
 *   - the world is 256 px square at zoom 0 and doubles each level (project/unproject take the app's own zoom
 *     number, whole or fractional);
 *   - Web Mercator on a sphere of radius 6378137 m, with latitude clamped to +-85.0511287798 degrees, which is where
 *     that square ends;
 *   - a distance over the ground is the great circle on a sphere of radius 6371000 m (the haversine), which is what
 *     every measurement the app shows is made of.
 * Nothing here draws and nothing here knows a map. Nothing in the app uses it yet.
 *
 * Largely adapted from Leaflet 1.9.4 (BSD 2-Clause: js/mapkit/LICENSE-leaflet).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};

  const DEG = Math.PI / 180;
  const MAX_LATITUDE = 85.0511287798;  // where the square world ends
  const R_MERC = 6378137;              // the sphere the projection is drawn on
  const R_EARTH = 6371000;             // the sphere a distance is measured on
  const isArray = Array.isArray;

  // A number for display: six decimals by default, or none at all when told false.
  const formatNum = (n, p) => p === false ? n : (p = Math.pow(10, p === undefined ? 6 : p), Math.round(n * p) / p);
  // x brought into [min, max] by going round (the antimeridian): max itself stays max when it is allowed to.
  function wrapNum(x, range, includeMax) {
    const max = range[1], min = range[0], d = max - min;
    return x === max && includeMax ? x : ((x - min) % d + d) % d + min;
  }

  /* ---------------------------------------------------------------- a point in pixels */

  function Point(x, y, round) {
    this.x = round ? Math.round(x) : x;
    this.y = round ? Math.round(y) : y;
  }

  Point.prototype = {
    clone() { return new Point(this.x, this.y); },
    add(p) { return this.clone()._add(toPoint(p)); },
    _add(p) { this.x += p.x; this.y += p.y; return this; },
    subtract(p) { return this.clone()._subtract(toPoint(p)); },
    _subtract(p) { this.x -= p.x; this.y -= p.y; return this; },
    divideBy(n) { return this.clone()._divideBy(n); },
    _divideBy(n) { this.x /= n; this.y /= n; return this; },
    multiplyBy(n) { return this.clone()._multiplyBy(n); },
    _multiplyBy(n) { this.x *= n; this.y *= n; return this; },
    scaleBy(p) { return new Point(this.x * p.x, this.y * p.y); },
    unscaleBy(p) { return new Point(this.x / p.x, this.y / p.y); },
    round() { return this.clone()._round(); },
    _round() { this.x = Math.round(this.x); this.y = Math.round(this.y); return this; },
    floor() { return this.clone()._floor(); },
    _floor() { this.x = Math.floor(this.x); this.y = Math.floor(this.y); return this; },
    ceil() { return this.clone()._ceil(); },
    _ceil() { this.x = Math.ceil(this.x); this.y = Math.ceil(this.y); return this; },
    trunc() { return this.clone()._trunc(); },
    _trunc() { this.x = Math.trunc(this.x); this.y = Math.trunc(this.y); return this; },
    distanceTo(p) { p = toPoint(p); const dx = p.x - this.x, dy = p.y - this.y; return Math.sqrt(dx * dx + dy * dy); },
    equals(p) { p = toPoint(p); return p.x === this.x && p.y === this.y; },
    // Whether p is inside the box this point spans around the origin (not "is p this point").
    contains(p) { p = toPoint(p); return Math.abs(p.x) <= Math.abs(this.x) && Math.abs(p.y) <= Math.abs(this.y); },
    toString() { return 'Point(' + formatNum(this.x) + ', ' + formatNum(this.y) + ')'; }
  };

  // A point from whatever the caller had: a Point, [x, y], { x, y }, or two numbers.
  function toPoint(x, y, round) {
    if (x instanceof Point) return x;
    if (isArray(x)) return new Point(x[0], x[1]);
    if (x === undefined || x === null) return x;
    if (typeof x === 'object' && 'x' in x && 'y' in x) return new Point(x.x, x.y);
    return new Point(x, y, round);
  }

  /* ---------------------------------------------------------------- a point on the ground */

  function LatLng(lat, lng, alt) {
    if (isNaN(lat) || isNaN(lng)) throw new Error('Invalid LatLng object: (' + lat + ', ' + lng + ')');
    this.lat = +lat;
    this.lng = +lng;
    if (alt !== undefined) this.alt = +alt;
  }

  LatLng.prototype = {
    // Two places are the same place when neither coordinate differs by more than the margin (a billionth of a
    // degree by default, which is a tenth of a millimeter).
    equals(other, maxMargin) {
      if (!other) return false;
      other = toLatLng(other);
      return Math.max(Math.abs(this.lat - other.lat), Math.abs(this.lng - other.lng)) <= (maxMargin === undefined ? 1e-9 : maxMargin);
    },
    distanceTo(other) { return distance(this, toLatLng(other)); },
    // The same place written with its longitude inside [-180, 180].
    wrap() { return new LatLng(this.lat, wrapNum(this.lng, [-180, 180], true), this.alt); },
    // A square of ground this many meters across, centered here.
    toBounds(sizeInMeters) {
      const latAccuracy = 180 * sizeInMeters / 40075017,
        lngAccuracy = latAccuracy / Math.cos(DEG * this.lat);
      return toLatLngBounds([this.lat - latAccuracy, this.lng - lngAccuracy], [this.lat + latAccuracy, this.lng + lngAccuracy]);
    },
    clone() { return new LatLng(this.lat, this.lng, this.alt); },
    toString(p) { return 'LatLng(' + formatNum(this.lat, p) + ', ' + formatNum(this.lng, p) + ')'; }
  };

  // A place from whatever the caller had: a LatLng, [lat, lng] or [lat, lng, alt], { lat, lng } or { lat, lon }, or
  // two numbers. Nothing at all comes straight back (null stays null), and anything else is not a place.
  function toLatLng(a, b, c) {
    if (a instanceof LatLng) return a;
    if (isArray(a) && typeof a[0] !== 'object') {
      if (a.length === 3) return new LatLng(a[0], a[1], a[2]);
      if (a.length === 2) return new LatLng(a[0], a[1]);
      return null;
    }
    if (a === undefined || a === null) return a;
    if (typeof a === 'object' && 'lat' in a) return new LatLng(a.lat, 'lng' in a ? a.lng : a.lon, a.alt);
    if (b === undefined) return null;
    return new LatLng(a, b, c);
  }

  /* ---------------------------------------------------------------- a box of ground */

  function LatLngBounds(corner1, corner2) {
    if (!corner1) return;
    const latlngs = corner2 ? [corner1, corner2] : corner1;
    for (let i = 0, n = latlngs.length; i < n; i++) this.extend(latlngs[i]); // (nothing with a length is no corner at all)
  }

  LatLngBounds.prototype = {
    // Grow the box until it holds this place, or this other box as well. An empty box becomes exactly what it was
    // given, so a box built corner by corner starts at the first corner and not at [0, 0].
    extend(obj) {
      const sw = this._southWest, ne = this._northEast;
      let sw2, ne2;
      if (obj instanceof LatLng) { sw2 = obj; ne2 = obj; }
      else if (obj instanceof LatLngBounds) {
        sw2 = obj._southWest; ne2 = obj._northEast;
        if (!sw2 || !ne2) return this;
      } else return obj ? this.extend(toLatLng(obj) || toLatLngBounds(obj)) : this;

      if (!sw && !ne) { this._southWest = new LatLng(sw2.lat, sw2.lng); this._northEast = new LatLng(ne2.lat, ne2.lng); }
      else {
        sw.lat = Math.min(sw2.lat, sw.lat);
        sw.lng = Math.min(sw2.lng, sw.lng);
        ne.lat = Math.max(ne2.lat, ne.lat);
        ne.lng = Math.max(ne2.lng, ne.lng);
      }
      return this;
    },

    // A new box this much larger on every side, as a share of its own size (0.1: a tenth of its height above and
    // below, a tenth of its width to each side). A box of no size stays a box of no size.
    pad(bufferRatio) {
      const sw = this._southWest, ne = this._northEast,
        heightBuffer = Math.abs(sw.lat - ne.lat) * bufferRatio,
        widthBuffer = Math.abs(sw.lng - ne.lng) * bufferRatio;
      return new LatLngBounds(
        new LatLng(sw.lat - heightBuffer, sw.lng - widthBuffer),
        new LatLng(ne.lat + heightBuffer, ne.lng + widthBuffer));
    },

    getCenter() {
      return new LatLng((this._southWest.lat + this._northEast.lat) / 2, (this._southWest.lng + this._northEast.lng) / 2);
    },
    getSouthWest() { return this._southWest; },
    getNorthEast() { return this._northEast; },
    getNorthWest() { return new LatLng(this.getNorth(), this.getWest()); },
    getSouthEast() { return new LatLng(this.getSouth(), this.getEast()); },
    getWest() { return this._southWest.lng; },
    getSouth() { return this._southWest.lat; },
    getEast() { return this._northEast.lng; },
    getNorth() { return this._northEast.lat; },

    // Whether a place, or the whole of another box, lies inside this one (its edges count as inside).
    contains(obj) {
      obj = (typeof obj[0] === 'number' || obj instanceof LatLng || 'lat' in obj) ? toLatLng(obj) : toLatLngBounds(obj);
      const sw = this._southWest, ne = this._northEast;
      let sw2, ne2;
      if (obj instanceof LatLngBounds) { sw2 = obj.getSouthWest(); ne2 = obj.getNorthEast(); }
      else { sw2 = obj; ne2 = obj; }
      return sw2.lat >= sw.lat && ne2.lat <= ne.lat && sw2.lng >= sw.lng && ne2.lng <= ne.lng;
    },
    // Whether the two boxes share anything at all (touching edges count), and whether they share any area at all
    // (touching edges do not).
    intersects(bounds) {
      bounds = toLatLngBounds(bounds);
      const sw = this._southWest, ne = this._northEast, sw2 = bounds.getSouthWest(), ne2 = bounds.getNorthEast();
      return (ne2.lat >= sw.lat) && (sw2.lat <= ne.lat) && (ne2.lng >= sw.lng) && (sw2.lng <= ne.lng);
    },
    overlaps(bounds) {
      bounds = toLatLngBounds(bounds);
      const sw = this._southWest, ne = this._northEast, sw2 = bounds.getSouthWest(), ne2 = bounds.getNorthEast();
      return (ne2.lat > sw.lat) && (sw2.lat < ne.lat) && (ne2.lng > sw.lng) && (sw2.lng < ne.lng);
    },
    toBBoxString() { return [this.getWest(), this.getSouth(), this.getEast(), this.getNorth()].join(','); },
    equals(bounds, maxMargin) {
      if (!bounds) return false;
      bounds = toLatLngBounds(bounds);
      return this._southWest.equals(bounds.getSouthWest(), maxMargin) && this._northEast.equals(bounds.getNorthEast(), maxMargin);
    },
    // A box that was never given a corner holds nothing and answers nothing: every reader checks this first.
    isValid() { return !!(this._southWest && this._northEast); }
  };

  function toLatLngBounds(a, b) {
    if (a instanceof LatLngBounds) return a;
    return new LatLngBounds(a, b);
  }

  /* ---------------------------------------------------------------- the projection */

  // A place in Web Mercator meters, latitude clamped to where the square world ends.
  function mercator(latlng) {
    const lat = Math.max(Math.min(MAX_LATITUDE, latlng.lat), -MAX_LATITUDE), sin = Math.sin(lat * DEG);
    return new Point(R_MERC * latlng.lng * DEG, R_MERC * Math.log((1 + sin) / (1 - sin)) / 2);
  }
  function unmercator(point) {
    const d = 180 / Math.PI;
    return new LatLng((2 * Math.atan(Math.exp(point.y / R_MERC)) - Math.PI / 2) * d, point.x * d / R_MERC);
  }

  // How many pixels the whole world is across at this zoom (whole or fractional).
  const scale = zoom => 256 * Math.pow(2, zoom);
  const zoomFor = scale => Math.log(scale / 256) / Math.LN2;
  const MERC_HALF = 0.5 / (Math.PI * R_MERC); // meters -> a share of the world, which the zoom then scales

  // A place as a pixel of the world at this zoom: 0,0 is the north-west corner of the world.
  function project(latlng, zoom) {
    const m = mercator(toLatLng(latlng)), s = scale(zoom);
    return new Point(s * (MERC_HALF * m.x + 0.5), s * (-MERC_HALF * m.y + 0.5));
  }
  function unproject(point, zoom) {
    const p = toPoint(point), s = scale(zoom);
    return unmercator(new Point((p.x / s - 0.5) / MERC_HALF, (p.y / s - 0.5) / -MERC_HALF));
  }

  /* ---------------------------------------------------------------- a circle of so many meters
   * A circle on the ground is not a circle in the projection and not a circle on screen either: it is an ellipse,
   * with a middle of its own that is not the place it was given. Mercator stretches north-south more the further
   * from the equator, so the top of the circle is stretched more than the bottom, and the whole thing slides north.
   *
   * This is the previous library's own Circle._project, step for step and operation for operation: its radius as
   * degrees of latitude on the 6371000 m sphere; the middle of the projected top and bottom as the middle of the
   * ellipse; the degrees of longitude that arc spans at the latitude that middle projects back to; and from those
   * the half-width and the half-height in pixels. Everything that has to agree about a circle comes from here - the
   * box of ground it covers (js/mapkit/model.js), the ring of points it is drawn as and the pixels a click on it
   * must land in (js/mapkit/draw.js) - so that they cannot drift apart.
   *
   * In pixels of the world at zoom 0: the answer is the same place at any zoom (the arithmetic is linear in the
   * scale), and zoom 0 is where it rounds the way the library did at the zooms the app is used at. The latitude
   * clamp at the edge of the square world applies here as it does on screen, because projecting is where it
   * applies. */
  const CIRCLE_ZOOM = 0;
  function circleShape(center, mRadius) {
    const c = toLatLng(center), lat = c.lat, lng = c.lng;
    const latR = (mRadius / R_EARTH) / DEG;
    const top = project([lat + latR, lng], CIRCLE_ZOOM);
    const bottom = project([lat - latR, lng], CIRCLE_ZOOM);
    const p = top.add(bottom).divideBy(2);
    const lat2 = unproject(p, CIRCLE_ZOOM).lat;
    let lngR = Math.acos((Math.cos(latR * DEG) - Math.sin(lat * DEG) * Math.sin(lat2 * DEG)) /
      (Math.cos(lat * DEG) * Math.cos(lat2 * DEG))) / DEG;
    if (isNaN(lngR) || lngR === 0) lngR = latR / Math.cos(DEG * lat); // (at a pole, and where the arc degenerates)
    const rx = isNaN(lngR) ? 0 : p.x - project([lat2, lng - lngR], CIRCLE_ZOOM).x;
    // How tall: to the clamped top - but when the top and the middle are the same pixel (a circle of no size, or
    // one whose whole height is past the edge of the world) the library fell back to the circle's width, and the
    // circle came out round in the projection. Kept, because a project holds circles drawn under it.
    const ry = (p.y - top.y) || rx;
    return { center: p, rx, ry, zoom: CIRCLE_ZOOM };
  }

  // How far apart two places are over the ground, in meters: the great circle (haversine).
  function distance(a, b) {
    a = toLatLng(a); b = toLatLng(b);
    const lat1 = a.lat * DEG, lat2 = b.lat * DEG,
      sinDLat = Math.sin((b.lat - a.lat) * DEG / 2),
      sinDLon = Math.sin((b.lng - a.lng) * DEG / 2),
      h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
    return R_EARTH * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  /* ---------------------------------------------------------------- simplifying a line
   * Douglas-Peucker, after a first pass that drops points closer together than the tolerance. This decides the
   * geometry a piece of ink is saved with (js/ink.js), so it is the library's own arithmetic down to the operation
   * order: which square distance is compared with which, and which comparisons are strict. */

  // A list of points, not a list of lists of them (a line's own points, against a shape's rings).
  const isFlat = ll => !isArray(ll[0]) || (typeof ll[0][0] !== 'object' && typeof ll[0][0] !== 'undefined');

  const sqDist = (p1, p2) => { const dx = p2.x - p1.x, dy = p2.y - p1.y; return dx * dx + dy * dy; };

  // How far p is from the segment p1-p2, squared (or the nearest point on it, when not asked for the distance).
  function sqClosestPointOnSegment(p, p1, p2, wantSqDist) {
    let x = p1.x, y = p1.y;
    let dx = p2.x - x, dy = p2.y - y;
    const dot = dx * dx + dy * dy;
    let t;
    if (dot > 0) {
      t = ((p.x - x) * dx + (p.y - y) * dy) / dot;
      if (t > 1) { x = p2.x; y = p2.y; }
      else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p.x - x;
    dy = p.y - y;
    return wantSqDist ? dx * dx + dy * dy : new Point(x, y);
  }

  // The first pass: keep a point only once it is further than the tolerance from the last one kept, and always keep
  // the last point of the line.
  function reducePoints(points, sqTolerance) {
    const reduced = [points[0]];
    let prev = 0;
    const len = points.length;
    for (let i = 1; i < len; i++) {
      if (sqDist(points[i], points[prev]) > sqTolerance) { reduced.push(points[i]); prev = i; }
    }
    if (prev < len - 1) reduced.push(points[len - 1]);
    return reduced;
  }

  function simplifyStep(points, markers, sqTolerance, first, last) {
    let maxSqDist = 0, index;
    for (let i = first + 1; i <= last - 1; i++) {
      const d = sqClosestPointOnSegment(points[i], points[first], points[last], true);
      if (d > maxSqDist) { index = i; maxSqDist = d; }
    }
    if (maxSqDist > sqTolerance) {
      markers[index] = 1;
      simplifyStep(points, markers, sqTolerance, first, index);
      simplifyStep(points, markers, sqTolerance, index, last);
    }
  }

  // The points of a line, thinned to those further than `tolerance` pixels from the line the rest already draw. No
  // tolerance, or no points: the same points back, in a list of their own.
  function simplify(points, tolerance) {
    if (!tolerance || !points.length) return points.slice();
    const sqTolerance = tolerance * tolerance;
    points = reducePoints(points, sqTolerance);
    const len = points.length, markers = new Uint8Array(len);
    markers[0] = markers[len - 1] = 1;
    simplifyStep(points, markers, sqTolerance, 0, len - 1);
    const out = [];
    for (let i = 0; i < len; i++) if (markers[i]) out.push(points[i]);
    return out;
  }

  kit.Point = Point;
  kit.point = toPoint;
  kit.LatLng = LatLng;
  kit.latLng = toLatLng;
  kit.LatLngBounds = LatLngBounds;
  kit.latLngBounds = toLatLngBounds;
  kit.project = project;
  kit.unproject = unproject;
  kit.circleShape = circleShape;
  kit.distance = distance;
  kit.mercator = mercator;         // (the raw projection, in meters: what the clipping work reads)
  kit.unmercator = unmercator;
  kit.scale = scale;
  kit.zoomForScale = zoomFor;
  kit.formatNum = formatNum;
  kit.MAX_LATITUDE = MAX_LATITUDE;
  kit.R_MERC = R_MERC;
  kit.R_EARTH = R_EARTH;
  // The projection under its own name, which is how the shape arithmetic reaches it (js/geometry.js). Its `bounds`
  // is not here: that is a box in pixels, a value type the renderer brings with it.
  kit.Projection = { SphericalMercator: { R: R_MERC, MAX_LATITUDE, project: mercator, unproject: unmercator } };
  kit.LineUtil = { simplify, isFlat };
})(window.MB);
