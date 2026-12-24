/* GenGIS map kit - the furniture around the map, and the page helpers the app reaches the engine's DOM with.
 *
 * Four of the five things in this file are what the app has always asked a map library for and keeps asking for by
 * the same names:
 *   - DomUtil and DomEvent: make an element, add and remove a class, set an opacity; listen, stop an event, and keep
 *     a click or a wheel inside a piece of furniture instead of letting it reach the map;
 *   - Browser: the two facts about the device the app reads (this screen's pixel density, and whether it can be
 *     animated in 3D);
 *   - Control: a thing with a place in one of the map's four corners, declared with Control.extend and added with
 *     addTo(map). The scale bar, the status line, the clock, the legends, the locate buttons and the presenter bar
 *     are all of these;
 *   - the four corners themselves: a host inside the map's element, with the same stacking and the same order a
 *     control is put into a corner in, because css/app.css lays the corners out as columns and js/ui.js and
 *     js/grids.js measure them to keep the toolbar and the grid labels clear of them.
 * The fifth is the map's own two controls: the zoom buttons (data-mb-act="zoom-in" / "zoom-out") and the credits
 * (data-mb="credits"), which count each text so a credit several sources share stays up until the last of them
 * goes - the end-to-end specs and js/datalayers.js both rest on exactly that.
 *
 * Nothing here knows MapLibre, and nothing here draws on the map.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};
  const { Class, setOptions } = kit;

  /* ---------------------------------------------------------------- the page */

  const splitWords = s => String(s).trim().split(/\s+/).filter(Boolean);

  const DomUtil = {
    create(tagName, className, container) {
      const el = document.createElement(tagName);
      el.className = className || '';
      if (container) container.appendChild(el);
      return el;
    },
    get(id) { return typeof id === 'string' ? document.getElementById(id) : id; },
    hasClass(el, name) { return el.classList.contains(name); },
    addClass(el, name) { for (const c of splitWords(name)) el.classList.add(c); },
    removeClass(el, name) { for (const c of splitWords(name)) el.classList.remove(c); },
    setClass(el, name) { el.className = name; },
    getClass(el) { return el.className; },
    setOpacity(el, value) { el.style.opacity = value; },
    remove(el) { if (el && el.parentNode) el.parentNode.removeChild(el); },
    empty(el) { while (el.firstChild) el.removeChild(el.firstChild); },
    toFront(el) { const p = el.parentNode; if (p && p.lastChild !== el) p.appendChild(el); },
    toBack(el) { const p = el.parentNode; if (p && p.firstChild !== el) p.insertBefore(el, p.firstChild); }
  };

  // An event the app has handled itself: stopped here, and marked as stopped so a handler further along the same
  // element knows it was (the drawing tools read that mark).
  function stopPropagation(e) {
    if (e.stopPropagation) e.stopPropagation();
    else if (e.originalEvent) e.originalEvent._stopped = true;
    else e.cancelBubble = true;
    e._stopped = true;
    return DomEvent;
  }
  function preventDefault(e) { if (e.preventDefault) e.preventDefault(); else e.returnValue = false; return DomEvent; }

  // A handler given a context is added as a bound copy, so the copy is remembered against (element, type, function,
  // context): off() is only ever called with the very function that was added, which is the one case a bound copy
  // would otherwise not be found again.
  const boundHandlers = new WeakMap();
  function remember(el, type, fn, context, copy) {
    let list = boundHandlers.get(el);
    if (!list) boundHandlers.set(el, list = []);
    list.push({ type, fn, context, copy });
  }
  function forget(el, type, fn, context) {
    const list = boundHandlers.get(el);
    if (!list) return null;
    const i = list.findIndex(h => h.type === type && h.fn === fn && h.context === context);
    return i < 0 ? null : list.splice(i, 1)[0].copy;
  }

  const DomEvent = {
    on(el, types, fn, context) {
      if (types && typeof types === 'object') { for (const type in types) DomEvent.on(el, type, types[type], fn); return DomEvent; }
      for (const type of splitWords(types)) {
        if (!context) { el.addEventListener(type, fn, false); continue; }
        const copy = fn.bind(context);
        remember(el, type, fn, context, copy);
        el.addEventListener(type, copy, false);
      }
      return DomEvent;
    },
    off(el, types, fn, context) {
      if (types && typeof types === 'object') { for (const type in types) DomEvent.off(el, type, types[type], fn); return DomEvent; }
      for (const type of splitWords(types)) el.removeEventListener(type, (context && forget(el, type, fn, context)) || fn, false);
      return DomEvent;
    },
    stopPropagation,
    preventDefault,
    stop(e) { preventDefault(e); stopPropagation(e); return DomEvent; },
    // A piece of furniture over the map: a press, a tap or a double-click on it is not one on the map (which would
    // deselect, place an object or zoom).
    disableClickPropagation(el) {
      DomEvent.on(el, 'mousedown touchstart dblclick contextmenu', stopPropagation);
      el._mbDisableClick = true;
      return DomEvent;
    },
    disableScrollPropagation(el) { DomEvent.on(el, 'wheel', stopPropagation); return DomEvent; },
    getPropagationPath(e) { return e.composedPath ? e.composedPath() : [e.target]; }
  };

  const Browser = {
    // This screen's pixel density, and whether the browser animates in 3D (which is what a tile fade rides on).
    get retina() { return (window.devicePixelRatio || 1) > 1; },
    get any3d() { return !!(window.CSS && window.CSS.supports && window.CSS.supports('transform', 'translate3d(0,0,0)')); },
    // A device that reports a screen orientation, or says "mobile" in its user agent, as js/tiles.js reads it too.
    get mobile() {
      return typeof orientation !== 'undefined' || /mobile/.test(String((navigator && navigator.userAgent) || '').toLowerCase());
    },
    get touch() { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window; }
  };

  /* ---------------------------------------------------------------- a thing in a corner */

  const CORNERS = ['topleft', 'topright', 'bottomleft', 'bottomright'];

  const Control = Class.extend({
    options: { position: 'topright' },
    initialize(options) { setOptions(this, options); },

    getPosition() { return this.options.position; },
    setPosition(position) {
      const map = this._map;
      if (map) map.removeControl(this);
      this.options.position = position;
      if (map) map.addControl(this);
      return this;
    },
    getContainer() { return this._container; },

    addTo(map) {
      this.remove();
      this._map = map;
      const container = this._container = this.onAdd(map);
      DomUtil.addClass(container, 'mb-control');
      const corner = map.cornerFor(this.getPosition());
      // A corner is a column: a top one grows downwards, a bottom one upwards, so the newest control in a bottom
      // corner goes above those already there - which is where the scale bar and the credits sit under each other.
      if (corner) {
        if (this.getPosition().indexOf('bottom') !== -1) corner.insertBefore(container, corner.firstChild);
        else corner.appendChild(container);
      }
      map.on('unload', this.remove, this);
      return this;
    },

    remove() {
      if (!this._map) return this;
      DomUtil.remove(this._container);
      if (this.onRemove) this.onRemove(this._map);
      this._map.off('unload', this.remove, this);
      this._map = null;
      this._container = null;
      return this;
    },

    // What a button inside a control does after it has been pressed: put the keyboard back on the map, so the arrow
    // keys and +/- go on working.
    _refocusOnMap() {
      const el = this._map && this._map.getContainer && this._map.getContainer().querySelector('canvas');
      if (el && el.focus) el.focus({ preventScroll: true });
    }
  });

  // The host of the four corners, inside the map's own element and above everything the map draws.
  function makeCorners(container) {
    const host = DomUtil.create('div', 'mb-control-container', container);
    const corners = {};
    for (const name of CORNERS) {
      const vertical = name.indexOf('bottom') === 0 ? 'bottom' : 'top';
      const horizontal = name.indexOf('left') >= 0 ? 'left' : 'right';
      corners[name] = DomUtil.create('div', `mb-${vertical} mb-${horizontal}`, host);
    }
    return { host, corners };
  }

  /* ---------------------------------------------------------------- the map's own two controls */

  // The + and - buttons. Each carries data-mb-act, which is what a test presses and what js/ui.js reads: no spec
  // names the map library (tests/parity.test.js).
  const Zoom = Control.extend({
    options: { position: 'topright', zoomInTitle: 'Zoom in', zoomOutTitle: 'Zoom out' },

    onAdd(map) {
      const bar = DomUtil.create('div', 'mb-bar mb-zoomctl');
      this._in = this._button(bar, 'zoom-in', '+', this.options.zoomInTitle, () => map.zoomIn());
      this._out = this._button(bar, 'zoom-out', '\u2212', this.options.zoomOutTitle, () => map.zoomOut());
      this._update();
      map.on('zoomend zoomlevelschange', this._update, this);
      return bar;
    },
    onRemove(map) { map.off('zoomend zoomlevelschange', this._update, this); },

    _button(bar, act, text, title, press) {
      const a = DomUtil.create('a', 'mb-zoom-btn', bar);
      a.href = '#';
      a.textContent = text;
      a.title = title;
      a.setAttribute('role', 'button');
      a.setAttribute('aria-label', title);
      a.setAttribute('data-mb-act', act);
      DomEvent.on(a, 'click', e => {
        DomEvent.stop(e);
        press();
        this._refocusOnMap();
      });
      return a;
    },

    // At the end of its range a button says so rather than doing nothing (css/app.css dims it).
    _update() {
      const map = this._map;
      if (!map || !this._in) return;
      const z = map.getZoom();
      const set = (a, off) => {
        a.classList.toggle('mb-disabled', off);
        a.setAttribute('aria-disabled', off ? 'true' : 'false');
      };
      set(this._out, z <= map.getMinZoom());
      set(this._in, z >= map.getMaxZoom());
    }
  });

  // The credits of what is on the map. Each text is counted: several sources may name the same one (two FAA layers,
  // a base map and a data layer), and it stays up until the last of them has taken it back. The counting is what
  // js/datalayers.js and js/adsb.js lean on, and tests/datalayers.test.js describes.
  const Credits = Control.extend({
    options: { position: 'bottomright', prefix: false },

    initialize(options) {
      setOptions(this, options);
      this._attributions = {};
    },

    onAdd(map) {
      map.attributionControl = this;
      this._container = DomUtil.create('div', 'mb-credits');
      this._container.setAttribute('data-mb', 'credits');
      DomEvent.disableClickPropagation(this._container);
      this._update();
      return this._container;
    },

    addAttribution(text) {
      if (!text) return this;
      this._attributions[text] = (this._attributions[text] || 0) + 1;
      this._update();
      return this;
    },
    removeAttribution(text) {
      if (!text) return this;
      if (this._attributions[text]) this._attributions[text]--;
      this._update();
      return this;
    },
    setPrefix(prefix) { this.options.prefix = prefix; this._update(); return this; },

    // The texts that are up, in the order they were first named, joined as the map has always joined them. Each is
    // the provider's own markup, already sifted by MB.safeAttribution (js/store.js): the kit adds no second path to
    // the page and no escaping of its own, so a credit cannot be made safe here and unsafe there.
    _update() {
      if (!this._container) return;
      const parts = Object.keys(this._attributions).filter(t => this._attributions[t] > 0);
      if (this.options.prefix) parts.unshift(this.options.prefix);
      this._container.innerHTML = parts.join(' | ');
    }
  });

  kit.DomUtil = DomUtil;
  kit.DomEvent = DomEvent;
  kit.Browser = Browser;
  kit.Control = Control;
  kit.control = options => new Control(options);
  kit.control.zoom = options => new Zoom(options);
  kit.control.attribution = options => new Credits(options);
  kit.Control.Zoom = Zoom;
  kit.Control.Attribution = Credits;
  kit.CONTROL_CORNERS = CORNERS;
  kit.makeCorners = makeCorners;
})(window.MB);
