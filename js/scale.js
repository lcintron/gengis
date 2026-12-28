/* GenGIS - two-block scale bar (bottom-right), metric or imperial */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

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

  // Whether the middle figure and the end one both fit under the bar, told without measuring them: the width of a
  // character, and the room between the two that keeps "300" beside "about 600 m" from reading as one line.
  const CHAR_PX = 6, GAP_PX = 16;

  MB.TwoBlockScale = L.Control.extend({
    options: { position: 'bottomright', maxWidth: 200 },

    onAdd(map) {
      this._map = map;
      this._el = L.DomUtil.create('div', 'mb-scale');
      this._labels = null; this._w = this._mid = this._end = this._showMid = null; // (built, and written, afresh)
      L.DomEvent.disableClickPropagation(this._el);
      map.on('move zoom zoomend moveend resize', this.update, this);
      this.update();
      return this._el;
    },

    onRemove(map) { map.off('move zoom zoomend moveend resize', this.update, this); },

    update() {
      const map = this._map;
      if (!map || !this._el) return;
      const y = map.getSize().y / 2;
      const maxMeters = map.distance(map.containerPointToLatLng([0, y]), map.containerPointToLatLng([this.options.maxWidth, y]));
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
      // On a bar too short for both, the middle figure is left out: the end one would cover it.
      const showMid = width / 2 >= (mid.length / 2 + end.length) * CHAR_PX + GAP_PX;
      if (!this._labels) {
        this._el.innerHTML = '<div class="mb-scale-bar"><span></span><span></span></div><div class="mb-scale-labels"><span>0</span><span></span><span></span></div>';
        this._labels = this._el.querySelectorAll('.mb-scale-labels span');
      }
      if (width !== this._w) { this._el.style.width = width + 'px'; this._w = width; }
      if (mid !== this._mid) { this._labels[1].textContent = mid; this._mid = mid; }
      if (end !== this._end) { this._labels[2].textContent = end; this._end = end; }
      if (showMid !== this._showMid) { this._labels[1].style.display = showMid ? '' : 'none'; this._showMid = showMid; }
    }
  });
})(window.MB);
