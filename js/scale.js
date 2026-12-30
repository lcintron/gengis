/* GenGIS - two-block scale bar (bottom-right), metric or imperial */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // (adapted from Leaflet 1.9.4, BSD 2-Clause: js/mapkit/LICENSE-leaflet)
  function roundNum(num) {
    if (!(num > 0)) return 0;
    const pow10 = Math.pow(10, Math.floor(Math.log10(num)));
    let d = num / pow10;
    d = d >= 10 ? 10 : d >= 5 ? 5 : d >= 3 ? 3 : d >= 2 ? 2 : 1;
    return pow10 * d;
  }
  // The figures as the reader's own language writes them. Asking the browser to format a number is dear (a pan asks
  // sixty times a second, for two figures, and the answer is nearly always the one it gave last time), so each answer
  // is kept: the bar shows a handful of round numbers in a whole session.
  const said = new Map();
  function fmt(n) {
    let out = said.get(n);
    if (out === undefined) {
      out = n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 0 : 2 });
      if (said.size > 200) said.clear(); // (a session's worth of round numbers, and never a list that grows for ever)
      said.set(n, out);
    }
    return out;
  }

  // The middle figure is left out where the end one would cover it. Tilted, the two are kept this far apart as well:
  // "300" close beside "about 600 m" reads as one line.
  const TILTED_GAP_PX = 16;
  // How wide a figure is drawn. (Off the page, where the bar is written the first time, nothing has a width: about
  // so much a character then, until it can be measured.)
  const CHAR_PX = 6;
  const widthOf = el => (el.getBoundingClientRect ? el.getBoundingClientRect().width : 0);

  MB.TwoBlockScale = MB.kit.Control.extend({
    options: { position: 'bottomright', maxWidth: 200 },

    onAdd(map) {
      this._map = map;
      this._el = MB.kit.DomUtil.create('div', 'mb-scale');
      this._labels = null; this._w = this._mid = this._end = this._showMid = null; this._midPx = this._endPx = 0; // (built, and written, afresh)
      MB.kit.DomEvent.disableClickPropagation(this._el);
      map.on('move zoom zoomend moveend resize', this.update, this);
      this.update();
      return this._el;
    },

    onRemove(map) { map.off('move zoom zoomend moveend resize', this.update, this); },

    update() {
      const map = this._map;
      if (!map || !this._el) return;
      const y = map.getSize().y / 2;
      const maxMeters = map.distance(map.fromLevel([0, y]), map.fromLevel([this.options.maxWidth, y])); // (hills left out: the map's scale, not the slope there)
      if (!(maxMeters > 0)) return;
      const half = maxMeters / 2;
      const { perMeter, unit } = MB.scaleUnit(half);
      const block = roundNum(half * perMeter);
      const total = block * 2;
      const width = Math.round(this.options.maxWidth * total / (maxMeters * perMeter));
      // Tilted, the bar is true for the row of ground across the middle of the screen and nothing else: the
      // nearer ground is drawn larger and the farther smaller, so the distance is said to be about that, once, at
      // the end.
      const tilted = !!(map.getPitch && map.getPitch());
      const mid = fmt(block), end = (tilted ? '\u2248\u2009' : '') + fmt(total) + ' ' + unit;
      if (!this._labels) {
        this._el.innerHTML = '<div class="mb-scale-bar"><span></span><span></span></div><div class="mb-scale-labels"><span>0</span><span></span><span></span></div>';
        this._labels = this._el.querySelectorAll('.mb-scale-labels span');
      }
      if (width !== this._w) { this._el.style.width = width + 'px'; this._w = width; }
      if (mid !== this._mid) { this._labels[1].textContent = mid; this._mid = mid; this._midPx = 0; }
      if (end !== this._end) { this._labels[2].textContent = end; this._end = end; this._endPx = 0; }
      // measured only when a figure has changed: asking for a width makes the page lay itself out
      if (!this._midPx || !this._endPx) {
        if (this._showMid === false) { this._labels[1].style.display = ''; this._showMid = true; } // (hidden, it has none)
        this._midPx = widthOf(this._labels[1]); this._endPx = widthOf(this._labels[2]);
      }
      const gap = width / 2 - (this._midPx || mid.length * CHAR_PX) / 2 - (this._endPx || end.length * CHAR_PX);
      const showMid = tilted ? gap >= TILTED_GAP_PX : gap > 0;
      if (showMid !== this._showMid) { this._labels[1].style.display = showMid ? '' : 'none'; this._showMid = showMid; }
    }
  });
})(window.MB);
