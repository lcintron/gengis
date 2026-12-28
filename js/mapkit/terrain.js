/* GenGIS map kit - the shape of the ground: relief shading, a hillshade over the base map and under the drawing.
 *
 * The engine is given gengis-dem://t/{z}/{x}/{y} and asks this file for every elevation tile; this file asks the
 * store (js/elevstore.js), which answers from memory, from this device or from the service. So a tile is downloaded
 * once whoever wants it, a place seen before is shaded with no connection, and no address reaches the engine.
 *
 * Nothing here runs until relief is first switched on: no protocol, no source, no request.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};

  const SCHEME = 'gengis-dem';
  const SOURCE = 'mapterhorn'; // (the readout can be set to another source; its coarse levels are no ground to shade)
  const SIZE = 512;            // the service's tiles; the engine cannot join tiles of different sizes
  const DEEPEST = 12;          // the level the worldwide data is whole at: deeper ones are stretched from it
  // The engine's own zoom numbers, one below the app's: shading from the app's zoom 5, weaker from 14 on, where the
  // data is stretched and gets soft.
  const FIRST_ZOOM = 4;
  const STRENGTH = ['interpolate', ['linear'], ['zoom'], 4, 0.3, 7, 0.45, 13, 0.45, 17, 0.15];

  // One tile's picture as the engine reads heights from it: the pixels as they are, no color handling. As an
  // ImageBitmap the engine's worker reads it, not the page.
  async function picture(what) {
    try {
      return await createImageBitmap(what, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    } catch (e) {
      if (!e || e.name !== 'TypeError') throw e; // older Safari refuses the options themselves, not the picture
      return createImageBitmap(what);
    }
  }
  // Where the service has no tile (404: open sea) the ground is level at 0 m. The picture is made anew each time,
  // because the engine gives it away to its worker.
  let sea = null;
  function level() {
    if (!sea) {
      sea = new ImageData(SIZE, SIZE);
      for (let i = 0; i < sea.data.length; i += 4) { sea.data[i] = 128; sea.data[i + 3] = 255; } // 128, 0, 0: 0 m
    }
    return picture(sea);
  }

  // Tiles that did not come since the source was put on the map (refreshRelief).
  let failures = 0;

  // A tile that is refused leaves the engine its coarser one, where it has that. The message names no address.
  async function handler(params, abort) {
    const m = /^gengis-dem:\/\/t\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    if (!m) throw new Error('elevation tile not available');
    const z = +m[1], x = +m[2], y = +m[3];
    const r = await MB.elevStore.get(SOURCE, z, x, y, { signal: abort && abort.signal });
    if (r.reason === 'absent') return { data: await level() };
    let data = null;
    if (r.bytes) {
      try { data = await picture(new Blob([r.bytes])); } catch (e) { /* not a picture */ }
      if (!data || data.width !== SIZE || data.height !== SIZE) { data = null; MB.elevStore.drop(SOURCE, z, x, y); }
    }
    if (!data) { failures++; throw new Error('elevation tile not loaded'); }
    return { data };
  }

  let added = false;
  function register() {
    if (added || !window.maplibregl) return;
    window.maplibregl.addProtocol(SCHEME, handler);
    added = true;
  }

  // A name of its own each time, as for the base map: under the same name the engine keeps the tiles it had.
  let generation = 0;
  function takeOff(map) {
    const id = map._relief, gl = map.engine();
    if (!id) return;
    map._relief = null;
    map.removeEngineLayer(id);
    if (gl.getSource(id)) gl.removeSource(id);
  }
  function putOn(map) {
    const id = map._relief = 'mb-relief-' + (++generation);
    failures = 0;
    register();
    map.engine().addSource(id, { type: 'raster-dem', tiles: [SCHEME + '://t/{z}/{x}/{y}'], tileSize: SIZE, encoding: 'terrarium', maxzoom: DEEPEST });
    map.addEngineLayer({
      id, type: 'hillshade', source: id, minzoom: FIRST_ZOOM,
      paint: {
        'hillshade-exaggeration': STRENGTH,
        // lit from the top left of the screen however the map is turned: lit from below, hills read as valleys
        'hillshade-illumination-anchor': 'viewport', 'hillshade-illumination-direction': 315,
        // light enough for the map's own names and lines to stay readable, on a light map as on a dark one
        'hillshade-shadow-color': 'rgba(20, 24, 40, 0.6)', 'hillshade-highlight-color': 'rgba(255, 255, 255, 0.28)', 'hillshade-accent-color': 'rgba(20, 24, 40, 0.3)'
      }
    }, 'relief');
  }

  kit.Map.include({
    // Relief shading, on or off. Off leaves neither a layer nor a source behind.
    setRelief(on) {
      this._reliefWanted = !!on;
      this.whenStyleReady(() => { // (the style is up a moment after the map: what is wanted by then counts)
        if (this._reliefWanted === !!this._relief) return;
        if (this._reliefWanted) putOn(this); else takeOff(this);
      });
      return this;
    },
    // The connection is back: tiles that did not come are asked for again. The others come from the store.
    refreshRelief() {
      if (this._relief && failures) { takeOff(this); putOn(this); }
      return this;
    }
  });

  kit.terrain = { scheme: SCHEME, handler, STRENGTH };
})(window.MB);
