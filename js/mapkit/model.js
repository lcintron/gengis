/* GenGIS map kit - the object model: the things the app makes and then asks about.
 *
 * A marker, a line, a shape, a rectangle, a circle, an image on the ground, a group of them, a file of GeoJSON. Each
 * one keeps its geometry, its options, its events and what it belongs to, and answers them by the names the app's
 * code already uses (getLatLng/setLatLng, getLatLngs/setLatLngs, getRadius/setRadius, getBounds, setStyle, addTo,
 * remove, addLayer, hasLayer, eachLayer, getLayers, toGeoJSON ...), with the same shapes of answer: a shape's points
 * come back as rings inside a list, a circle's box of ground comes out of its radius in meters, a group's box is the
 * boxes of what is in it.
 *
 * Nothing here draws. The methods that only mean something to a drawing - bindTooltip, bindPopup, setIcon,
 * bringToFront, redraw and the rest - keep what they were handed and answer with the object itself, so that whatever
 * draws these later can read what was asked for. getElement answers null: there is no element, because nothing has
 * been drawn. Nothing in the app uses any of this yet.
 *
 * Where an answer has a formula behind it, it is the one the current library uses, so that the app's saved projects
 * and everything measured from them stay what they were:
 *   - a circle's box: its radius as degrees of latitude (on the 6371000 m sphere), and the degrees of longitude that
 *     arc spans at the latitude the middle of the box projects to - which is the library's own Circle._project read
 *     back through its bounds, and comes out the same at every zoom;
 *   - the middle of a line: the point halfway along it, measured in Web Mercator meters;
 *   - the middle of a shape: the centroid of its outer ring, in the same meters;
 *   - both of those taken near [0, 0] first when the object is smaller than about 1700 m square, which is where the
 *     library moves it to keep the arithmetic away from float rounding.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit;
  const { Class, Evented, extend, setOptions, stamp } = kit;
  const { latLng, latLngBounds, point, LatLng, LatLngBounds, Point } = kit;
  const DEG = Math.PI / 180;
  const isArray = Array.isArray;

  // A list of points, not a list of lists of them (a line's own points, against a shape's rings).
  const isFlat = ll => !isArray(ll[0]) || (typeof ll[0][0] !== 'object' && typeof ll[0][0] !== 'undefined');

  /* ---------------------------------------------------------------- what every object can do */

  const Layer = Evented.extend({
    options: { pane: 'overlayPane', attribution: null, bubblingMouseEvents: true },

    // What it belongs to (a group, or the map once there is one): set when it is added, cleared when it is taken off.
    addTo(target) { if (target && target.addLayer) target.addLayer(this); return this; },
    remove() { return this.removeFrom(this._parent); },
    removeFrom(target) { if (target && target.removeLayer) target.removeLayer(this); return this; },

    // Nothing is drawn, so there is no element and no pane: a renderer answers these once there is one.
    getElement() { return null; },
    getPane() { return null; },
    getAttribution() { return this.options.attribution; },

    // The tip and the bubble an object carries: kept as they were given, drawn by nobody yet.
    bindTooltip(content, options) { this._tooltip = { content, options: options || {} }; return this; },
    unbindTooltip() { this._tooltip = null; return this; },
    getTooltip() { return this._tooltip; },
    setTooltipContent(content) { if (this._tooltip) this._tooltip.content = content; return this; },
    openTooltip() { this._tooltipOpen = true; return this; },
    closeTooltip() { this._tooltipOpen = false; return this; },
    toggleTooltip() { this._tooltipOpen = !this._tooltipOpen; return this; },
    isTooltipOpen() { return !!this._tooltipOpen; },

    bindPopup(content, options) { this._popup = { content, options: options || {} }; return this; },
    unbindPopup() { this._popup = null; return this; },
    getPopup() { return this._popup; },
    setPopupContent(content) { if (this._popup) this._popup.content = content; return this; },
    openPopup() { this._popupOpen = true; return this; },
    closePopup() { this._popupOpen = false; return this; },
    togglePopup() { this._popupOpen = !this._popupOpen; return this; },
    isPopupOpen() { return !!this._popupOpen; }
  });

  /* ---------------------------------------------------------------- lines, shapes and circles */

  // Everything the engine draws with a stroke and a fill. Its style is its options: setStyle writes into them, which
  // is how the app's style panel, its import styling and its data layers all work.
  const Path = Layer.extend({
    options: {
      stroke: true, color: '#3388ff', weight: 3, opacity: 1, lineCap: 'round', lineJoin: 'round',
      dashArray: null, dashOffset: null, fill: false, fillColor: null, fillOpacity: 0.2, fillRule: 'evenodd',
      interactive: true, bubblingMouseEvents: true
    },
    setStyle(style) { setOptions(this, style); return this; },
    redraw() { return this; },
    bringToFront() { this._front = true; return this; },
    bringToBack() { this._front = false; return this; }
  });

  const Polyline = Path.extend({
    options: { smoothFactor: 1, noClip: false },
    initialize(latlngs, options) { setOptions(this, options); this._setLatLngs(latlngs); },

    getLatLngs() { return this._latlngs; },
    setLatLngs(latlngs) { this._setLatLngs(latlngs); return this.redraw(); },
    isEmpty() { return !this._latlngs.length; },
    getBounds() { return this._bounds; },
    // Halfway along the line (of a line of several parts: along its first), measured on the ground.
    getCenter() { return polylineCenter(this._defaultShape()); },
    addLatLng(latlng, latlngs) {
      latlngs = latlngs || this._defaultShape();
      latlng = latLng(latlng);
      latlngs.push(latlng);
      this._bounds.extend(latlng);
      return this.redraw();
    },

    _setLatLngs(latlngs) { this._bounds = new LatLngBounds(); this._latlngs = this._convertLatLngs(latlngs || []); },
    _defaultShape() { return isFlat(this._latlngs) ? this._latlngs : this._latlngs[0]; },
    // Every point as the kit's own kind of place, however deeply the parts are nested, and the box of ground they
    // fall in worked out as they are read.
    _convertLatLngs(latlngs) {
      const out = [], flat = isFlat(latlngs);
      for (let i = 0; i < latlngs.length; i++) {
        if (flat) { out[i] = latLng(latlngs[i]); this._bounds.extend(out[i]); }
        else out[i] = this._convertLatLngs(latlngs[i]);
      }
      return out;
    },

    toGeoJSON(precision) {
      const multi = !isFlat(this._latlngs);
      return feature(this, { type: (multi ? 'Multi' : '') + 'LineString', coordinates: latLngsToCoords(this._latlngs, multi ? 1 : 0, false, precision) });
    }
  });

  // A closed shape: its points are always rings inside a list, even when it was given one plain ring - which is the
  // shape the app reads everywhere (its first ring is the outline, the rest are holes).
  const Polygon = Polyline.extend({
    options: { fill: true },
    _setLatLngs(latlngs) {
      Polyline.prototype._setLatLngs.call(this, latlngs);
      if (isFlat(this._latlngs)) this._latlngs = [this._latlngs];
    },
    _defaultShape() { return isFlat(this._latlngs[0]) ? this._latlngs[0] : this._latlngs[0][0]; },
    // A ring is closed by being a ring: a last point written on top of the first is dropped, so that a shape read
    // from a file (where every ring is written closed) holds the same points as one drawn by hand.
    _convertLatLngs(latlngs) {
      const ring = Polyline.prototype._convertLatLngs.call(this, latlngs), len = ring.length;
      if (len >= 2 && ring[0] instanceof LatLng && ring[0].equals(ring[len - 1])) ring.pop();
      return ring;
    },
    // The middle of its outer ring, by area.
    getCenter() { return polygonCenter(this._defaultShape()); },
    toGeoJSON(precision) {
      const holes = !isFlat(this._latlngs), multi = holes && !isFlat(this._latlngs[0]);
      let coords = latLngsToCoords(this._latlngs, multi ? 2 : holes ? 1 : 0, true, precision);
      if (!holes) coords = [coords];
      return feature(this, { type: (multi ? 'Multi' : '') + 'Polygon', coordinates: coords });
    }
  });

  // A shape built from a box of ground, and rebuilt from another one: its corners south-west, north-west, north-east,
  // south-east, which is the order every rectangle of a project is written in.
  const Rectangle = Polygon.extend({
    initialize(bounds, options) { Polygon.prototype.initialize.call(this, boundsToLatLngs(bounds), options); },
    setBounds(bounds) { return this.setLatLngs(boundsToLatLngs(bounds)); }
  });
  function boundsToLatLngs(bounds) {
    bounds = latLngBounds(bounds);
    return [bounds.getSouthWest(), bounds.getNorthWest(), bounds.getNorthEast(), bounds.getSouthEast()];
  }

  // A dot of a fixed size in pixels, wherever the map is looking: the data layers and the location dot draw with it.
  const CircleMarker = Path.extend({
    options: { fill: true, radius: 10 },
    initialize(latlng, options) { setOptions(this, options); this._latlng = latLng(latlng); this._radius = this.options.radius; },
    setLatLng(latlng) {
      const oldLatLng = this._latlng;
      this._latlng = latLng(latlng);
      this.redraw();
      return this.fire('move', { oldLatLng, latlng: this._latlng });
    },
    getLatLng() { return this._latlng; },
    setRadius(radius) { this.options.radius = this._radius = radius; return this.redraw(); },
    getRadius() { return this._radius; },
    // A style may carry a radius of its own, and then it is the radius (the app's style panel sends both together).
    setStyle(style) {
      const radius = (style && style.radius) || this._radius;
      Path.prototype.setStyle.call(this, style);
      this.setRadius(radius);
      return this;
    },
    toGeoJSON(precision) { return feature(this, { type: 'Point', coordinates: latLngToCoords(this.getLatLng(), precision) }); }
  });

  // A circle of a size on the ground, in meters: it grows and shrinks with the map, and has a box of ground.
  const Circle = CircleMarker.extend({
    initialize(latlng, options, legacyOptions) {
      if (typeof options === 'number') options = extend({}, legacyOptions, { radius: options });
      setOptions(this, options);
      this._latlng = latLng(latlng);
      if (isNaN(this.options.radius)) throw new Error('Circle radius cannot be NaN');
      this._mRadius = this.options.radius;
    },
    setRadius(radius) { this._mRadius = radius; return this.redraw(); },
    getRadius() { return this._mRadius; },
    getBounds() { return circleBounds(this._latlng, this._mRadius); },
    setStyle: Path.prototype.setStyle
  });

  /* ---------------------------------------------------------------- markers and what they are drawn with */

  // What a marker is drawn with: only the options, because the drawing is the renderer's.
  const DivIcon = Class.extend({
    options: { iconSize: [12, 12], html: false, bgPos: null, className: 'leaflet-div-icon' },
    initialize(options) { setOptions(this, options); }
  });

  const Marker = Layer.extend({
    options: {
      icon: null, interactive: true, keyboard: true, title: '', alt: 'Marker', zIndexOffset: 0, opacity: 1,
      riseOnHover: false, riseOffset: 250, pane: 'markerPane', shadowPane: 'shadowPane', bubblingMouseEvents: false,
      autoPanOnFocus: true, draggable: false, autoPan: false, autoPanPadding: [50, 50], autoPanSpeed: 10
    },
    initialize(latlng, options) { setOptions(this, options); this._latlng = latLng(latlng); },
    getLatLng() { return this._latlng; },
    setLatLng(latlng) {
      const oldLatLng = this._latlng;
      this._latlng = latLng(latlng);
      return this.fire('move', { oldLatLng, latlng: this._latlng });
    },
    setZIndexOffset(offset) { this.options.zIndexOffset = offset; return this; },
    getIcon() { return this.options.icon; },
    setIcon(icon) { this.options.icon = icon; return this; },
    setOpacity(opacity) { this.options.opacity = opacity; return this; },
    toGeoJSON(precision) { return feature(this, { type: 'Point', coordinates: latLngToCoords(this.getLatLng(), precision) }); }
  });

  /* ---------------------------------------------------------------- a picture on the ground */

  const ImageOverlay = Layer.extend({
    options: { opacity: 1, alt: '', interactive: false, crossOrigin: false, errorOverlayUrl: '', zIndex: 1, className: '' },
    initialize(url, bounds, options) { this._url = url; this._bounds = latLngBounds(bounds); setOptions(this, options); },
    setOpacity(opacity) { this.options.opacity = opacity; return this; },
    setStyle(style) { if (style && style.opacity) this.setOpacity(style.opacity); return this; },
    setUrl(url) { this._url = url; return this; },
    getUrl() { return this._url; },
    setBounds(bounds) { this._bounds = latLngBounds(bounds); return this; },
    getBounds() { return this._bounds; },
    getCenter() { return this._bounds.getCenter(); },
    setZIndex(value) { this.options.zIndex = value; return this; },
    bringToFront() { this._front = true; return this; },
    bringToBack() { this._front = false; return this; }
  });

  /* ---------------------------------------------------------------- groups */

  const LayerGroup = Layer.extend({
    initialize(layers, options) {
      setOptions(this, options);
      this._layers = {};
      if (layers) for (let i = 0; i < layers.length; i++) this.addLayer(layers[i]);
    },
    getLayerId(layer) { return stamp(layer); },
    addLayer(layer) { const id = this.getLayerId(layer); this._layers[id] = layer; layer._parent = this; return this; },
    removeLayer(layer) {
      const id = layer in this._layers ? layer : this.getLayerId(layer);
      const held = this._layers[id];
      if (held && held._parent === this) held._parent = null;
      delete this._layers[id];
      return this;
    },
    hasLayer(layer) {
      if (!layer) return false;
      const id = typeof layer === 'number' ? layer : this.getLayerId(layer);
      return id in this._layers;
    },
    clearLayers() { return this.eachLayer(this.removeLayer, this); },
    // The same method on everything in the group, with whatever arguments it takes.
    invoke(methodName) {
      const args = Array.prototype.slice.call(arguments, 1);
      for (const id in this._layers) { const l = this._layers[id]; if (l[methodName]) l[methodName].apply(l, args); }
      return this;
    },
    eachLayer(method, context) { for (const id in this._layers) method.call(context, this._layers[id], id, this); return this; },
    getLayer(id) { return this._layers[id]; },
    getLayers() { const out = []; this.eachLayer(l => out.push(l)); return out; },
    setZIndex(zIndex) { return this.invoke('setZIndex', zIndex); },
    toGeoJSON(precision) {
      const type = this.feature && this.feature.geometry && this.feature.geometry.type;
      if (type === 'MultiPoint') return multiToGeoJSON(this, 'MultiPoint', precision);
      const isCollection = type === 'GeometryCollection', jsons = [];
      this.eachLayer(layer => {
        if (!layer.toGeoJSON) return;
        const json = layer.toGeoJSON(precision);
        if (isCollection) { jsons.push(json.geometry); return; }
        const f = asFeature(json);
        if (f.type === 'FeatureCollection') jsons.push.apply(jsons, f.features); else jsons.push(f);
      });
      if (isCollection) return feature(this, { geometries: jsons, type: 'GeometryCollection' });
      return { type: 'FeatureCollection', features: jsons };
    }
  });

  // A group that is one thing: it has a box of ground, a style of its own to hand down, and it hears what the things
  // inside it fire (which is how a click on an imported object reaches the group that holds it).
  const FeatureGroup = LayerGroup.extend({
    addLayer(layer) {
      if (this.hasLayer(layer)) return this;
      if (layer.addEventParent) layer.addEventParent(this);
      LayerGroup.prototype.addLayer.call(this, layer);
      return this.fire('layeradd', { layer });
    },
    removeLayer(layer) {
      if (!this.hasLayer(layer)) return this;
      if (layer in this._layers) layer = this._layers[layer];
      if (layer.removeEventParent) layer.removeEventParent(this);
      LayerGroup.prototype.removeLayer.call(this, layer);
      return this.fire('layerremove', { layer });
    },
    setStyle(style) { return this.invoke('setStyle', style); },
    bringToFront() { return this.invoke('bringToFront'); },
    bringToBack() { return this.invoke('bringToBack'); },
    // Everything in it, together. What has no box of its own (a marker, a dot) counts as its one place.
    getBounds() {
      const bounds = new LatLngBounds();
      for (const id in this._layers) {
        const layer = this._layers[id];
        bounds.extend(layer.getBounds ? layer.getBounds() : layer.getLatLng());
      }
      return bounds;
    }
  });

  /* ---------------------------------------------------------------- GeoJSON */

  const coordsToLatLng = coords => new LatLng(coords[1], coords[0], coords[2]);

  function coordsToLatLngs(coords, levelsDeep, toLL) {
    const out = [];
    for (let i = 0; i < coords.length; i++) {
      out.push(levelsDeep ? coordsToLatLngs(coords[i], levelsDeep - 1, toLL) : (toLL || coordsToLatLng)(coords[i]));
    }
    return out;
  }

  const latLngToCoords = (ll, precision) => {
    ll = latLng(ll);
    return ll.alt === undefined
      ? [kit.formatNum(ll.lng, precision), kit.formatNum(ll.lat, precision)]
      : [kit.formatNum(ll.lng, precision), kit.formatNum(ll.lat, precision), kit.formatNum(ll.alt, precision)];
  };

  function latLngsToCoords(latlngs, levelsDeep, closed, precision) {
    const out = [];
    for (let i = 0; i < latlngs.length; i++) {
      out.push(levelsDeep ? latLngsToCoords(latlngs[i], levelsDeep - 1, closed, precision) : latLngToCoords(latlngs[i], precision));
    }
    if (!levelsDeep && closed && out.length > 0) out.push(out[0].slice());
    return out;
  }

  const asFeature = geojson => (geojson.type === 'Feature' || geojson.type === 'FeatureCollection')
    ? geojson : { type: 'Feature', properties: {}, geometry: geojson };
  const feature = (layer, geometry) => layer.feature ? extend({}, layer.feature, { geometry }) : asFeature(geometry);
  function multiToGeoJSON(group, type, precision) {
    const coords = [];
    group.eachLayer(layer => { coords.push(layer.toGeoJSON(precision).geometry.coordinates); });
    return feature(group, { type, coordinates: coords });
  }

  // One piece of GeoJSON as the object the app then holds.
  function geometryToLayer(geojson, options) {
    const geometry = geojson.type === 'Feature' ? geojson.geometry : geojson;
    const coords = geometry ? geometry.coordinates : null, layers = [];
    const pointToLayer = options && options.pointToLayer;
    const toLL = (options && options.coordsToLatLng) || coordsToLatLng;
    const asPoint = ll => pointToLayer ? pointToLayer(geojson, ll)
      : new Marker(ll, options && options.markersInheritOptions && options);
    if (!coords && !geometry) return null;

    switch (geometry.type) {
      case 'Point': return asPoint(toLL(coords));
      case 'MultiPoint':
        for (let i = 0; i < coords.length; i++) layers.push(asPoint(toLL(coords[i])));
        return new FeatureGroup(layers);
      case 'LineString':
      case 'MultiLineString':
        return new Polyline(coordsToLatLngs(coords, geometry.type === 'LineString' ? 0 : 1, toLL), options);
      case 'Polygon':
      case 'MultiPolygon':
        return new Polygon(coordsToLatLngs(coords, geometry.type === 'Polygon' ? 1 : 2, toLL), options);
      case 'GeometryCollection':
        for (let i = 0; i < geometry.geometries.length; i++) {
          const layer = geometryToLayer({ geometry: geometry.geometries[i], type: 'Feature', properties: geojson.properties }, options);
          if (layer) layers.push(layer);
        }
        return new FeatureGroup(layers);
      case 'FeatureCollection':
        for (let i = 0; i < geometry.features.length; i++) {
          const layer = geometryToLayer(geometry.features[i], options);
          if (layer) layers.push(layer);
        }
        return new FeatureGroup(layers);
      default: throw new Error('Invalid GeoJSON object.');
    }
  }

  const GeoJSON = FeatureGroup.extend({
    initialize(geojson, options) {
      setOptions(this, options);
      this._layers = {};
      if (geojson) this.addData(geojson);
    },
    addData(geojson) {
      const features = isArray(geojson) ? geojson : geojson.features;
      if (features) {
        for (let i = 0; i < features.length; i++) {
          const f = features[i];
          if (f.geometries || f.geometry || f.features || f.coordinates) this.addData(f);
        }
        return this;
      }
      const options = this.options;
      if (options.filter && !options.filter(geojson)) return this;
      const layer = geometryToLayer(geojson, options);
      if (!layer) return this;
      layer.feature = asFeature(geojson);
      layer.defaultOptions = layer.options;
      this.resetStyle(layer);
      if (options.onEachFeature) options.onEachFeature(geojson, layer);
      return this.addLayer(layer);
    },
    // Back to the style the file itself asks for, which is where a highlight is undone from.
    resetStyle(layer) {
      if (layer === undefined) return this.eachLayer(this.resetStyle, this);
      layer.options = extend({}, layer.defaultOptions);
      this._setLayerStyle(layer, this.options.style);
      return this;
    },
    setStyle(style) { return this.eachLayer(function (layer) { this._setLayerStyle(layer, style); }, this); },
    _setLayerStyle(layer, style) {
      if (!layer.setStyle) return;
      if (typeof style === 'function') style = style(layer.feature);
      layer.setStyle(style);
    }
  });

  /* ---------------------------------------------------------------- the formulas behind the answers */

  // The middle of a list of places, as plain averages: where the arithmetic below is moved to when the object is
  // small, so that subtracting two nearly equal projected numbers does not lose its precision.
  function centroid(coords) {
    let latSum = 0, lngSum = 0;
    for (let i = 0; i < coords.length; i++) { const p = latLng(coords[i]); latSum += p.lat; lngSum += p.lng; }
    return new LatLng(latSum / coords.length, lngSum / coords.length);
  }
  // Whether the object is small enough for that (about 1700 square meters, which is where the library draws the line).
  function nearOrigin(latlngs) {
    const b = latLngBounds(latlngs);
    const area = b.getNorthWest().distanceTo(b.getSouthWest()) * b.getNorthEast().distanceTo(b.getNorthWest());
    return area < 1700 ? centroid(latlngs) : new LatLng(0, 0);
  }
  // Every place of a ring, in Web Mercator meters, moved by that offset.
  function projectedRing(latlngs, offset) {
    const pts = [];
    for (let i = 0; i < latlngs.length; i++) {
      const p = latLng(latlngs[i]);
      pts.push(kit.mercator(new LatLng(p.lat - offset.lat, p.lng - offset.lng)));
    }
    return pts;
  }
  const unprojectBack = (pt, offset) => {
    const ll = kit.unmercator(point(pt));
    return new LatLng(ll.lat + offset.lat, ll.lng + offset.lng);
  };

  // The point halfway along a line, by length.
  function polylineCenter(latlngs) {
    if (!latlngs || latlngs.length === 0) throw new Error('latlngs not passed');
    if (!isFlat(latlngs)) latlngs = latlngs[0]; // (a line of several parts: its first part, as the library does)
    const offset = nearOrigin(latlngs), pts = projectedRing(latlngs, offset), len = pts.length;
    let halfDist = 0;
    for (let i = 0; i < len - 1; i++) halfDist += pts[i].distanceTo(pts[i + 1]) / 2;
    let center = null;
    if (halfDist === 0) center = pts[0];
    else {
      let dist = 0;
      for (let i = 0; i < len - 1; i++) {
        const p1 = pts[i], p2 = pts[i + 1], segDist = p1.distanceTo(p2);
        dist += segDist;
        if (dist > halfDist) {
          const ratio = (dist - halfDist) / segDist;
          center = [p2.x - ratio * (p2.x - p1.x), p2.y - ratio * (p2.y - p1.y)];
          break;
        }
      }
    }
    return unprojectBack(center, offset);
  }

  // The middle of a shape's outer ring, by area.
  function polygonCenter(latlngs) {
    if (!latlngs || latlngs.length === 0) throw new Error('latlngs not passed');
    if (!isFlat(latlngs)) latlngs = latlngs[0];
    const offset = nearOrigin(latlngs), pts = projectedRing(latlngs, offset), len = pts.length;
    let area = 0, x = 0, y = 0;
    for (let i = 0, j = len - 1; i < len; j = i++) {
      const p1 = pts[i], p2 = pts[j], f = p1.y * p2.x - p2.y * p1.x;
      x += (p1.x + p2.x) * f;
      y += (p1.y + p2.y) * f;
      area += f * 3;
    }
    return unprojectBack(area === 0 ? pts[0] : [x / area, y / area], offset);
  }

  // A circle's own box of ground, from its radius in meters (see the note at the top of this file). Worked out in
  // projected meters rather than in pixels, which is what makes it the same answer at every zoom; the clamp at the
  // edge of the square world applies here as it does on screen, because that is where the projection ends.
  function circleBounds(center, mRadius) {
    const lat = center.lat, lng = center.lng;
    const latR = (mRadius / kit.R_EARTH) / DEG;
    const top = kit.mercator(new LatLng(lat + latR, lng)).y, bottom = kit.mercator(new LatLng(lat - latR, lng)).y;
    const midY = (top + bottom) / 2, lat2 = kit.unmercator(new Point(0, midY)).lat;
    let lngR = Math.acos((Math.cos(latR * DEG) - Math.sin(lat * DEG) * Math.sin(lat2 * DEG)) /
      (Math.cos(lat * DEG) * Math.cos(lat2 * DEG))) / DEG;
    if (isNaN(lngR) || lngR === 0) lngR = latR / Math.cos(DEG * lat); // (at a pole, and where the arc degenerates)
    // How far north and south: normally to the clamped top and bottom - but when those are the same place (a circle
    // of no size, or one whose whole height is past the edge of the world) the library falls back to the circle's
    // width, and the box comes out square in the projection. Kept, because a project holds circles drawn under it.
    const halfY = (top - midY) || (kit.R_MERC * lngR * DEG);
    const north = kit.unmercator(new Point(0, midY + halfY)).lat, south = kit.unmercator(new Point(0, midY - halfY)).lat;
    return latLngBounds([south, lng - lngR], [north, lng + lngR]);
  }

  /* ---------------------------------------------------------------- what the app calls */

  kit.Layer = Layer;
  kit.Path = Path;
  kit.Marker = Marker;
  kit.DivIcon = DivIcon;
  kit.Polyline = Polyline;
  kit.Polygon = Polygon;
  kit.Rectangle = Rectangle;
  kit.CircleMarker = CircleMarker;
  kit.Circle = Circle;
  kit.ImageOverlay = ImageOverlay;
  kit.LayerGroup = LayerGroup;
  kit.FeatureGroup = FeatureGroup;
  kit.GeoJSON = GeoJSON;

  kit.marker = (latlng, options) => new Marker(latlng, options);
  kit.divIcon = options => new DivIcon(options);
  kit.polyline = (latlngs, options) => new Polyline(latlngs, options);
  kit.polygon = (latlngs, options) => new Polygon(latlngs, options);
  kit.rectangle = (bounds, options) => new Rectangle(bounds, options);
  kit.circleMarker = (latlng, options) => new CircleMarker(latlng, options);
  kit.circle = (latlng, options, legacyOptions) => new Circle(latlng, options, legacyOptions);
  kit.imageOverlay = (url, bounds, options) => new ImageOverlay(url, bounds, options);
  kit.layerGroup = (layers, options) => new LayerGroup(layers, options);
  kit.featureGroup = (layers, options) => new FeatureGroup(layers, options);
  kit.geoJSON = (geojson, options) => new GeoJSON(geojson, options);
})(window.MB);
