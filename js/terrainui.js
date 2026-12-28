/* GenGIS - terrain: relief shading and 3D ground on the map (js/mapkit/terrain.js draws them), their switches in
 * Settings > Terrain, and the credit. Off unless switched on or saved on with the project that is opened. While one of
 * them is on, elevation tiles of the ground in view are asked for, so the section says who from.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // The words are its own: the readout's credit (js/elevation.js) stays out of an exported picture, this one
  // belongs in it, because the picture shows the ground.
  const CREDIT = 'Terrain: &copy; <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>, Copernicus GLO-30';
  let credited = false;
  const TILT = 50; // degrees

  MB.terrain = {
    get relief() { return !!(MB.state.terrain && MB.state.terrain.relief); },
    get threeD() { return !!(MB.state.terrain && MB.state.terrain.threeD); },

    init() {
      MB.on('project', () => { this.apply(); this.renderSection(); });
      window.addEventListener('online', () => MB.map.refreshRelief());
      this.apply();
    },

    setRelief(on) { this._set({ relief: !!on }); },
    // 3D ground stands up only while the map is tilted, so switching it on tilts a flat one.
    setThreeD(on) {
      this._set({ threeD: !!on });
      if (on && !MB.map.getPitch()) MB.map.setCamera({ pitch: TILT }, { animate: true });
    },
    _set(what) {
      MB.state.terrain = Object.assign({ relief: this.relief, threeD: this.threeD }, what);
      if (MB.autosave) MB.autosave();
      this.apply();
      this.renderSection();
    },

    apply() {
      const on = this.relief || this.threeD, ctl = MB.map.attributionControl;
      MB.map.setRelief(this.relief);
      MB.map.setGround(this.threeD);
      if (!ctl || on === credited) return;
      if (on) ctl.addAttribution(CREDIT); else ctl.removeAttribution(CREDIT);
      credited = on;
    },

    // As in a project file: only when something is on, so that a project without terrain is written as it always was.
    forProject() {
      if (!this.relief && !this.threeD) return null;
      return Object.assign({}, this.relief ? { relief: true } : null, this.threeD ? { threeD: true } : null);
    },
    // And read from one: a file can hold anything, and only a true is on.
    fromProject(t) {
      const on = k => !!t && typeof t === 'object' && t[k] === true;
      return { relief: on('relief'), threeD: on('threeD') };
    },

    renderSection() {
      const box = document.getElementById('terrainSection');
      if (!box) return;
      const focused = document.activeElement && /^set(Relief|ThreeD)$/.test(document.activeElement.id) ? document.activeElement.id : null;
      box.innerHTML = `<label class="check"><input type="checkbox" id="setRelief" aria-describedby="setReliefHint"${this.relief ? ' checked' : ''}> Relief shading</label>
        <label class="check"><input type="checkbox" id="setThreeD" aria-describedby="setThreeDHint setReliefHint"${this.threeD ? ' checked' : ''}> 3D terrain</label>
        <p class="field-hint" id="setThreeDHint">The ground stands up while the map is tilted. Distances and areas are measured on the level, not along slopes.</p>
        <p class="field-hint" id="setReliefHint">Both load elevation tiles from tiles.mapterhorn.com for the area on screen: about 30 m worldwide (Copernicus GLO-30), national data where available. Saved with the project.</p>`;
      box.querySelector('#setRelief').addEventListener('change', e => this.setRelief(e.target.checked));
      box.querySelector('#setThreeD').addEventListener('change', e => this.setThreeD(e.target.checked));
      if (focused) box.querySelector('#' + focused).focus();
    }
  };
})(window.MB);
