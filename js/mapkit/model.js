/* GenGIS map kit - the object model: the things the app makes and then asks about.
 *
 * A marker, a line, a shape, a rectangle, a circle, an image on the ground, a group of them, a file of GeoJSON. Each
 * one keeps its geometry, its options, its events and what it belongs to, and answers them by the names the app's
 * code already uses (getLatLng/setLatLng, getLatLngs/setLatLngs, getRadius/setRadius, getBounds, setStyle, addTo,
 * remove, addLayer, hasLayer, eachLayer, getLayers, toGeoJSON ...), with the same shapes of answer: a shape's points
 * come back as rings inside a list, a circle's box of ground comes out of its radius in meters, a group's box is the
 * boxes of what is in it.
 *
 * Nothing here draws. The methods that only mean something to a drawing - setIcon, bringToFront, redraw and the
 * rest - keep what they were handed and answer with the object itself, so that whatever draws these later can read
 * what was asked for. getElement answers null: there is no element, because nothing has been drawn. A tip and a
 * bubble are objects of their own (Tooltip, Popup): they hold their content, their options over the library's own
 * defaults and the object they belong to, and they are never open, because being open means being on a map.
 * Nothing in the app uses any of this yet.
 *
 * ---------------------------------------------------------------- the map this is waiting for
 * There is no map in the kit yet; the facade brings one. Everything here is written against the contract the
 * library's own map keeps, and tests/mapkitmodel.test.js drives all of it through a stub, so the map that arrives
 * has something to be held to:
 *   - addLayer(layer): anything without a _layerAdd is not a layer and is thrown over. Keyed by MB.kit.stamp(layer);
 *     a layer already on the map is not added twice. It sets layer._mapToAdd = the map, calls layer.beforeAdd(map)
 *     if the layer has one, and then - once the map is ready to draw - calls layer._layerAdd({ target: map }).
 *   - _layerAdd (here, not the map's): sets layer._map, subscribes the layer's own getEvents() if it has one, calls
 *     layer.onAdd(map), fires 'add' on the layer and 'layeradd' { layer } on the map.
 *   - removeLayer(layer): calls layer.onRemove(map) - every layer here has one, so the map never has to ask - then
 *     drops it, fires 'layerremove' { layer } on the map and 'remove' on the layer, and only then leaves
 *     layer._map and layer._mapToAdd null. That order matters: a tip closes itself on its object's 'remove', and
 *     it can only do that while the object still knows its map. A layer that was only ever waiting - taken off
 *     again before the map could draw it - is dropped in silence instead: no onRemove and neither event, because
 *     it was never added to anything. (The call to _layerAdd it is still queued for runs all the same, and the
 *     hasLayer check at the top of _layerAdd is what stops it.)
 *   - hasLayer(layer): whether that layer is on the map now.
 *   - getPane(name): whatever the renderer draws into; a layer asks for the one its options name.
 * A tip and a bubble are layers of the map like any other, so opening one is the map taking it and closing one is
 * the map dropping it; a bubble's own onAdd/onRemove fire 'popupopen'/'popupclose' on the map and on the object it
 * belongs to (js/tools.js:271 listens for 'popupopen'), and a tip's fire 'tooltipopen'/'tooltipclose'.
 * Being on a map and being in a group are two different things, and the app relies on that (js/features.js:235-237
 * and :319-320 take an object out of its group and off the map one after the other): a group only passes what it
 * holds on to the map while the group itself is on one.
 *
 * ---------------------------------------------------------------- the formulas
 * Where an answer has a formula behind it, it is the one the current library uses, so that the app's saved projects
 * and everything measured from them stay what they were:
 *   - a circle's box: the library's own Circle._project, read back through its bounds - its radius as degrees of
 *     latitude on the 6371000 m sphere, the degrees of longitude that arc spans at the latitude the middle of the
 *     box projects to, worked out in pixels of the world at zoom 0 (the library uses the map's current zoom; the
 *     answer is the same place at any of them, and the pixels of zoom 0 are where it rounds the same way);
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
  const isFlat = kit.LineUtil.isFlat;

  /* ---------------------------------------------------------------- what every object can do */

  const Layer = Evented.extend({
    options: { pane: 'overlayPane', attribution: null, bubblingMouseEvents: true },

    // Which map it is on: _mapToAdd the moment the map takes it, _map once the map has it drawn. A group it is in is
    // a different thing entirely, and is not recorded here (see the contract at the top of this file).
    addTo(map) { map.addLayer(this); return this; },
    remove() { return this.removeFrom(this._map || this._mapToAdd); },
    removeFrom(obj) { if (obj) obj.removeLayer(this); return this; },

    // What the map calls once it is ready to draw this layer.
    _layerAdd(e) {
      const map = e.target;
      if (!map.hasLayer(this)) return;
      this._map = map;
      if (this.getEvents) {
        const events = this.getEvents();
        map.on(events, this);
        this.once('remove', function () { map.off(events, this); }, this);
      }
      this.onAdd(map);
      this.fire('add');
      map.fire('layeradd', { layer: this });
    },

    // Nothing is drawn, so there is no element: a renderer answers this once there is one. A pane is the map's.
    getElement() { return null; },
    getPane(name) { return this._map && this._map.getPane ? this._map.getPane(name ? (this.options[name] || name) : this.options.pane) : null; },
    getAttribution() { return this.options.attribution; },

    // A tip or a bubble handed over whole, or made from content and options. Handed over whole, it takes the extra
    // options and remembers which object it belongs to; made here, it is reused when the same object is bound again
    // with no options of its own (so rebinding only the text keeps where and how it is shown).
    _initOverlay(OverlayClass, old, content, options) {
      let overlay = content;
      if (content instanceof OverlayClass) { setOptions(content, options); content._source = this; }
      else { overlay = (options || !old) ? new OverlayClass(options, this) : old; overlay.setContent(content); }
      return overlay;
    },

    /* A tip and a bubble follow the object they belong to, because the object listens to itself for them. Only the
     * three the library's own handlers need nothing drawn and no pointer for are here:
     *   - 'remove' (the object taken off the map): the tip or bubble closes with it;
     *   - 'move' (setLatLng): it follows;
     *   - 'add', for a permanent tip only (the object put on the map, or its group shown): it opens.
     * The rest of the library's set - mouseover, mouseout, click, keypress, mousemove for a sticky tip, and the
     * focus and blur of the object's own element - is hover, clicking and the keyboard, and comes with the facade.
     * (MB.tooltipDelay, js/util.js, is the wait before a hover opens a tip.)
     */
    _initTooltipInteractions(remove) {
      if (!remove && this._tooltipHandlersAdded) return;
      const onOff = remove ? 'off' : 'on';
      const events = { remove: this.closeTooltip, move: this._moveTooltip };
      if (this._tooltip.options.permanent) events.add = this._openTooltip;
      this[onOff](events);
      this._tooltipHandlersAdded = !remove;
    },
    _openTooltip(e) {
      if (!this._tooltip || !this._map) return;
      this._tooltip._source = e.layer || e.target || this;
      this.openTooltip(this._tooltip.options.sticky ? e.latlng : undefined);
    },
    _moveTooltip(e) {
      let latlng = e.latlng, containerPoint, layerPoint;
      if (this._tooltip.options.sticky && e.originalEvent && this._map.mouseEventToContainerPoint) {
        containerPoint = this._map.mouseEventToContainerPoint(e.originalEvent);
        layerPoint = this._map.containerPointToLayerPoint(containerPoint);
        latlng = this._map.layerPointToLatLng(layerPoint);
      }
      this._tooltip.setLatLng(latlng);
    },

    bindTooltip(content, options) {
      if (this._tooltip && this.isTooltipOpen()) this.unbindTooltip();
      this._tooltip = this._initOverlay(Tooltip, this._tooltip, content, options);
      this._initTooltipInteractions();
      if (this._tooltip.options.permanent && this._map && this._map.hasLayer(this)) this.openTooltip();
      return this;
    },
    unbindTooltip() {
      if (this._tooltip) { this._initTooltipInteractions(true); this.closeTooltip(); this._tooltip = null; }
      return this;
    },
    getTooltip() { return this._tooltip; },
    setTooltipContent(content) { if (this._tooltip) this._tooltip.setContent(content); return this; },
    openTooltip(latlng) {
      if (this._tooltip) {
        if (!(this instanceof FeatureGroup)) this._tooltip._source = this;
        if (this._tooltip._prepareOpen(latlng)) this._tooltip.openOn(this._map);
      }
      return this;
    },
    closeTooltip() { if (this._tooltip) return this._tooltip.close(); },
    toggleTooltip() { if (this._tooltip) this._tooltip.toggle(this); return this; },
    // As the library: an object with no tip at all is not asked whether its tip is open.
    isTooltipOpen() { return this._tooltip.isOpen(); },

    _movePopup(e) { this._popup.setLatLng(e.latlng); },

    bindPopup(content, options) {
      this._popup = this._initOverlay(Popup, this._popup, content, options);
      if (!this._popupHandlersAdded) {
        this.on({ remove: this.closePopup, move: this._movePopup });
        this._popupHandlersAdded = true;
      }
      return this;
    },
    // As the library: unbinding leaves an open bubble where it is - it is the map's layer now, not the object's.
    unbindPopup() {
      if (this._popup) {
        this.off({ remove: this.closePopup, move: this._movePopup });
        this._popupHandlersAdded = false;
        this._popup = null;
      }
      return this;
    },
    getPopup() { return this._popup; },
    setPopupContent(content) { if (this._popup) this._popup.setContent(content); return this; },
    openPopup(latlng) {
      if (this._popup) {
        if (!(this instanceof FeatureGroup)) this._popup._source = this;
        if (this._popup._prepareOpen(latlng || this._latlng)) this._popup.openOn(this._map);
      }
      return this;
    },
    closePopup() { if (this._popup) this._popup.close(); return this; },
    togglePopup() { if (this._popup) this._popup.toggle(this); return this; },
    isPopupOpen() { return !!this._popup && this._popup.isOpen(); },

    // Nothing of the object's own is drawn, so these do nothing; the map calls them all the same, and a tip, a
    // bubble and a group of layers have their own.
    onAdd() {},
    onRemove() {}
  });

  /* ---------------------------------------------------------------- a tip and a bubble
   * Both are layers of the map in their own right, which is what "open" means: a tip is open when it is on a map.
   * Off a map - which is everywhere, until the facade brings one - opening one does nothing and it stays closed.
   * They hold their content and their options; the box they are drawn in, where it is placed and how it is panned
   * into view belong to the renderer. */

  const DivOverlay = Layer.extend({
    options: { interactive: false, offset: [0, 0], className: '', pane: undefined, content: '' },
    // Made either from a place (a bubble of its own, not an object's) or from options and the object it belongs to.
    initialize(options, source) {
      if (options && (options instanceof LatLng || isArray(options))) { this._latlng = latLng(options); setOptions(this, source); }
      else { setOptions(this, options); this._source = source; }
      if (this.options.content) this._content = this.options.content;
    },
    openOn(map) {
      map = arguments.length ? map : this._source._map;
      if (!map.hasLayer(this)) map.addLayer(this);
      return this;
    },
    close() { if (this._map) this._map.removeLayer(this); return this; },
    toggle(source) {
      if (this._map) this.close();
      else {
        if (arguments.length) this._source = source; else source = this._source;
        this._prepareOpen();
        this.openOn(source._map);
      }
      return this;
    },
    getLatLng() { return this._latlng; },
    setLatLng(latlng) { this._latlng = latLng(latlng); if (this._map) this.update(); return this; },
    getContent() { return this._content; },
    setContent(content) { this._content = content; this.update(); return this; },
    getElement() { return this._container; },
    update() { /* the drawing's business: there is none yet */ },
    isOpen() { return !!this._map && this._map.hasLayer(this); },
    bringToFront() { return this; },
    bringToBack() { return this; },
    // Where it would open, and whether it can: an object that is on no map has nothing to open over.
    _prepareOpen(latlng) {
      let source = this._source;
      if (!source._map) return false;
      // A group that is one thing opens over the first of its objects that is on the map. A plain layerGroup is not
      // one thing and has no place of its own, so, as the library does, it is asked for one and has none.
      if (source instanceof FeatureGroup) {
        source = null;
        const layers = this._source._layers;
        for (const id in layers) if (layers[id]._map) { source = layers[id]; break; }
        if (!source) return false;
        this._source = source;
      }
      if (!latlng) {
        if (source.getCenter) latlng = source.getCenter();
        else if (source.getLatLng) latlng = source.getLatLng();
        else if (source.getBounds) latlng = source.getBounds().getCenter();
        else throw new Error('Unable to get source layer LatLng.');
      }
      this.setLatLng(latlng);
      if (this._map) this.update();
      return true;
    }
  });

  const Tooltip = DivOverlay.extend({
    options: { pane: 'tooltipPane', offset: [0, 0], direction: 'auto', permanent: false, sticky: false, opacity: 0.9 },
    // Opening and closing a tip is said twice over: once by the map, once by the object it belongs to, which also
    // hears from here on what the tip itself fires.
    onAdd(map) {
      map.fire('tooltipopen', { tooltip: this });
      if (this._source) { this.addEventParent(this._source); this._source.fire('tooltipopen', { tooltip: this }, true); }
    },
    onRemove(map) {
      map.fire('tooltipclose', { tooltip: this });
      if (this._source) { this.removeEventParent(this._source); this._source.fire('tooltipclose', { tooltip: this }, true); }
    }
  });

  const Popup = DivOverlay.extend({
    options: {
      pane: 'popupPane', offset: [0, 7], maxWidth: 300, minWidth: 50, maxHeight: null, autoPan: true,
      autoPanPaddingTopLeft: null, autoPanPaddingBottomRight: null, autoPanPadding: [5, 5], keepInView: false,
      closeButton: true, autoClose: true, closeOnEscapeKey: true, className: ''
    },
    // One bubble at a time on a map, unless this one says otherwise.
    openOn(map) {
      map = arguments.length ? map : this._source._map;
      if (!map.hasLayer(this) && map._popup && map._popup.options.autoClose) map.removeLayer(map._popup);
      map._popup = this;
      return DivOverlay.prototype.openOn.call(this, map);
    },
    // 'popupopen' and 'popupclose' on the map, and on the object the bubble belongs to (js/tools.js:271 listens for
    // the first). Stopping the click that would close it again is the facade's: that is a pointer.
    onAdd(map) {
      map.fire('popupopen', { popup: this });
      if (this._source) this._source.fire('popupopen', { popup: this }, true);
    },
    onRemove(map) {
      map.fire('popupclose', { popup: this });
      if (this._source) this._source.fire('popupclose', { popup: this }, true);
    }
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
    // A shape holds one empty ring rather than no points at all, so it is empty when its first ring is.
    isEmpty() { return !this._latlngs.length || !this._latlngs[0].length; },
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

  // What a marker is drawn with: only the options, because the drawing is the renderer's. An icon's addresses are
  // kept as the library keeps them - bare file names - because the folder they sit in is read off the stylesheet
  // when they are drawn, and nothing is drawn here.
  const Icon = Class.extend({
    options: { popupAnchor: [0, 0], tooltipAnchor: [0, 0], crossOrigin: false },
    initialize(options) { setOptions(this, options); }
  });
  const IconDefault = Icon.extend({
    options: {
      iconUrl: 'marker-icon.png', iconRetinaUrl: 'marker-icon-2x.png', shadowUrl: 'marker-shadow.png',
      iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [1, -34], tooltipAnchor: [16, -28], shadowSize: [41, 41]
    }
  });
  const DivIcon = Icon.extend({
    options: { iconSize: [12, 12], html: false, bgPos: null, className: 'leaflet-div-icon' }
  });

  const Marker = Layer.extend({
    options: {
      icon: new IconDefault(), interactive: true, keyboard: true, title: '', alt: 'Marker', zIndexOffset: 0, opacity: 1,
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
    // Membership of the group, and - only while the group itself is on a map - of that map too.
    addLayer(layer) {
      const id = this.getLayerId(layer);
      this._layers[id] = layer;
      if (this._map) this._map.addLayer(layer);
      return this;
    },
    removeLayer(layer) {
      const id = layer in this._layers ? layer : this.getLayerId(layer);
      if (this._map && this._layers[id]) this._map.removeLayer(this._layers[id]);
      delete this._layers[id];
      return this;
    },
    // (a number is one of the group's own ids; nothing at all is in no group, which the library would throw over)
    hasLayer(layer) {
      if (!layer && layer !== 0) return false;
      const id = typeof layer === 'number' ? layer : this.getLayerId(layer);
      return id in this._layers;
    },
    // The group put on a map puts everything it holds on it, and takes it all off again.
    onAdd(map) { this.eachLayer(map.addLayer, map); },
    onRemove(map) { this.eachLayer(map.removeLayer, map); },
    clearLayers() { return this.eachLayer(this.removeLayer, this); },
    // The same method on everything in the group, with whatever arguments it takes.
    invoke(methodName) {
      const args = Array.prototype.slice.call(arguments, 1);
      for (const id in this._layers) { const l = this._layers[id]; if (l[methodName]) l[methodName].apply(l, args); }
      return this;
    },
    eachLayer(method, context) { for (const id in this._layers) method.call(context, this._layers[id]); return this; },
    getLayer(id) { return this._layers[id]; },
    getLayers() { const out = []; this.eachLayer(out.push, out); return out; },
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
      // How deep this part really goes, not how deep the deepest one does: a shape of several parts may hold a part
      // that is one plain ring, and that part is still a ring of points.
      out.push(levelsDeep
        ? latLngsToCoords(latlngs[i], isFlat(latlngs[i]) ? 0 : levelsDeep - 1, closed, precision)
        : latLngToCoords(latlngs[i], precision));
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

  /* A circle's own box of ground, from its radius in meters: the library's own Circle._project, step for step and
   * operation for operation, read back through its getBounds.
   *
   * The library works in pixels of the view, so the one thing to choose here is which zoom's pixels. The answer is
   * the same place at any zoom - the arithmetic is linear in the scale - but not the same float, and zoom 0 is where
   * it rounds the way the library does: at zoom 0 every circle this is tested with comes out bit for bit as the
   * library's does at the zooms the app is used at. The latitude clamp at the edge of the square world applies
   * here as it does on screen, because projecting is where it applies. */
  const CIRCLE_ZOOM = 0;
  function circleBounds(center, mRadius) {
    const lat = center.lat, lng = center.lng;
    const latR = (mRadius / kit.R_EARTH) / DEG;
    const top = kit.project([lat + latR, lng], CIRCLE_ZOOM);
    const bottom = kit.project([lat - latR, lng], CIRCLE_ZOOM);
    const p = top.add(bottom).divideBy(2);
    const lat2 = kit.unproject(p, CIRCLE_ZOOM).lat;
    let lngR = Math.acos((Math.cos(latR * DEG) - Math.sin(lat * DEG) * Math.sin(lat2 * DEG)) /
      (Math.cos(lat * DEG) * Math.cos(lat2 * DEG))) / DEG;
    if (isNaN(lngR) || lngR === 0) lngR = latR / Math.cos(DEG * lat); // (at a pole, and where the arc degenerates)
    const radius = isNaN(lngR) ? 0 : p.x - kit.project([lat2, lng - lngR], CIRCLE_ZOOM).x;
    // How far north and south: to the clamped top and bottom - but when those are the same pixel (a circle of no
    // size, or one whose whole height is past the edge of the world) the library falls back to the circle's width,
    // and the box comes out square in the projection. Kept, because a project holds circles drawn under it.
    const half = point(radius, (p.y - top.y) || radius);
    return latLngBounds(kit.unproject(p.subtract(half), CIRCLE_ZOOM), kit.unproject(p.add(half), CIRCLE_ZOOM));
  }

  /* ---------------------------------------------------------------- what the app calls */

  kit.Layer = Layer;
  kit.Path = Path;
  kit.Marker = Marker;
  kit.Icon = Icon;
  kit.Icon.Default = IconDefault;
  kit.DivIcon = DivIcon;
  kit.DivOverlay = DivOverlay;
  kit.Tooltip = Tooltip;
  kit.Popup = Popup;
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
  kit.icon = options => new Icon(options);
  kit.divIcon = options => new DivIcon(options);
  // A tip or a bubble of its own, not an object's: made from a place and options, or from options and a source.
  kit.tooltip = (options, source) => new Tooltip(options, source);
  kit.popup = (options, source) => new Popup(options, source);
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
