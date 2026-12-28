/* GenGIS - terrain: relief shading on the map (js/mapkit/terrain.js draws it), its switch in Settings > Terrain, and
 * its credit. Off unless switched on or saved on with the project that is opened. While it is on, elevation tiles of
 * the ground in view are asked for, so the switch says who from.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // The words are the relief's own: the readout's credit (js/elevation.js) stays out of an exported picture, this one
  // belongs in it, because the picture shows the shading.
  const CREDIT = 'Relief: &copy; <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>, Copernicus GLO-30';
  let credited = false;

  MB.terrain = {
    get relief() { return !!(MB.state.terrain && MB.state.terrain.relief); },

    init() {
      MB.on('project', () => { this.apply(); this.renderSection(); });
      window.addEventListener('online', () => MB.map.refreshRelief());
      this.apply();
    },

    setRelief(on) {
      MB.state.terrain = { relief: !!on };
      if (MB.autosave) MB.autosave();
      this.apply();
      this.renderSection();
    },

    apply() {
      const on = this.relief, ctl = MB.map.attributionControl;
      MB.map.setRelief(on);
      if (!ctl || on === credited) return;
      if (on) ctl.addAttribution(CREDIT); else ctl.removeAttribution(CREDIT);
      credited = on;
    },

    // As in a project file: only when something is on, so that a project without terrain is written as it always was.
    forProject() { return this.relief ? { relief: true } : null; },
    // And read from one: a file can hold anything, and only a true is on.
    fromProject(t) { return { relief: !!t && typeof t === 'object' && t.relief === true }; },

    renderSection() {
      const box = document.getElementById('terrainSection');
      if (!box) return;
      const focused = document.activeElement && document.activeElement.id === 'setRelief';
      box.innerHTML = `<label class="check"><input type="checkbox" id="setRelief" aria-describedby="setReliefHint"${this.relief ? ' checked' : ''}> Relief shading</label>
        <p class="field-hint" id="setReliefHint">Shades hills and valleys. Loads elevation tiles from tiles.mapterhorn.com for the area on screen: about 30 m worldwide (Copernicus GLO-30), national data where available. Saved with the project.</p>`;
      const tick = box.querySelector('#setRelief');
      tick.addEventListener('change', e => this.setRelief(e.target.checked));
      if (focused) tick.focus();
    }
  };
})(window.MB);
