/* GenGIS - the compass: which way the map is facing, and the way back.
 *
 * A needle under the locate bar, top right. It is there only while the map is turned or tilted - a map that is
 * north-up and flat has nothing to say and nothing to put back - and a click on it eases the map back to north and
 * flat. Shift+N does the same from the keyboard (js/ui.js), and so does "Face north" in the project menu.
 *
 * The needle is turned by the map's own bearing through --mb-bearing, the one variable the kit writes on the map
 * while it turns (js/mapkit/map.js): the needle follows the turn frame by frame without a line of JavaScript per
 * frame. All this file watches for is whether there is anything to show at all.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // A compass rose: the ring, the needle (north half filled), and N at the top. The needle is the part that turns.
  const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
    '<g class="mb-compass-needle">' +
    '<path d="M12 4.5l3.2 8.2L12 11l-3.2 1.7z" fill="#e4572e" stroke="none"/>' +
    '<path d="M12 19.5l-3.2-8.2L12 13l3.2-1.7z" fill="currentColor" stroke="none" opacity=".55"/>' +
    '</g></svg>';

  MB.compass = {
    ctl: null, btn: null, shown: null,

    init() {
      if (!MB.map || this.btn) return;
      const self = this;
      const Ctl = MB.kit.Control.extend({
        options: { position: 'topright' },
        onAdd() {
          const ctl = self.ctl = MB.kit.DomUtil.create('div', 'mb-compass-ctl');
          MB.kit.DomEvent.disableClickPropagation(ctl);
          const bar = MB.kit.DomUtil.create('div', 'mb-bar mb-compass', ctl);
          const a = self.btn = MB.kit.DomUtil.create('a', '', bar);
          a.href = '#';
          a.setAttribute('role', 'button');
          a.innerHTML = ICON;
          MB.kit.DomEvent.on(a, 'click', e => { MB.kit.DomEvent.preventDefault(e); self.faceNorth(); });
          self.render();
          return ctl;
        }
      });
      new Ctl().addTo(MB.map);
      // While the map turns or tilts, and whenever it has finished doing either.
      MB.map.on('rotate rotateend pitch pitchend moveend', () => this.render());
      this.render();
    },

    // Whether there is anything to put back.
    turned() { return !!(MB.map && (MB.map.getBearing() || MB.map.getPitch())); },

    // The map back to north and flat, as a move the eye can follow.
    faceNorth() {
      if (!MB.map || !MB.map.setCamera) return;
      MB.map.setCamera({ bearing: 0, pitch: 0 }, { animate: true });
      this.render();
    },

    // Shown only while the map is turned or tilted, and saying what it will do when it is. Called once a frame
    // while the map turns, so nothing is written unless it has changed.
    render() {
      if (!this.ctl) return;
      const on = this.turned();
      if (on !== this.shown) {
        this.shown = on;
        this.ctl.hidden = !on;
      }
      if (!on) return;
      const flat = !MB.map.getPitch();
      if (flat === this._flat) return;
      this._flat = flat;
      const title = flat ? 'Face north (Shift+N)' : 'Face north and flat (Shift+N)';
      this.btn.title = title;
      this.btn.setAttribute('aria-label', title);
    }
  };
})(window.MB);
