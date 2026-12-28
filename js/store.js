/* GenGIS - state, layers, history, event bus */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  MB.state = {
    projectId: null,        // set when a project is created or opened
    projectName: 'Untitled map',
    units: 'metric',        // metric | imperial | nautical
    shortUnit: 'ft',        // nautical only: unit for distances under 0.1 NM (ft | m)
    basemap: 'esriSat',  // default base map for a new map (Esri World Imagery)
    showMeasurements: false,
    continueDrawing: true,
    snapping: true,
    autoColor: true,        // each new object gets its own color from the palette
    placeLabels: { countries: true, cities: true, marine: true }, // place names drawn on the map (js/places.js)
    declination: { on: false }, // magnetic declination lines and the click readout (js/declination.js)
    mgrsGrid: { on: false },    // the MGRS grid overlay (js/mgrs.js)
    latlonGrid: { on: false },  // the latitude/longitude grid (js/grids.js)
    gridLabels: 'edges',        // grid labels along the edges, or along the center lines
    terrain: { relief: false, threeD: false }, // relief shading and 3D terrain (js/terrainui.js)
    coordFormat: 'dd',          // coordinates shown as dd (decimal degrees), dm or dms
    layers: [],           // [{id, name, visible, locked}] bottom -> top
    activeLayerId: null,
    svgLibrary: {}        // id -> {id, name, dataUrl, aspect}
  };

  MB.groups = {};         // layerId -> L.featureGroup
  MB.featureLayers = {};  // featureId -> the map object (with .mb metadata)
  MB.selected = null;

  /* ---------- event bus ---------- */
  const listeners = {};
  MB.on = function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); };
  // Most listeners are set up once and stay; a gesture's are its own and go with it (js/edit/core.js).
  MB.off = function (ev, fn) {
    const list = listeners[ev];
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  // 'layers' and 'features' only say "show the layers / objects again": inside MB.batch (a project loaded, an undo,
  // an import) they are held and sent once at its end, not once per object.
  const HOLDABLE = ['layers', 'features'], held = new Set();
  let batching = 0;
  MB.emit = function (ev, data) {
    if (batching && data === undefined && HOLDABLE.includes(ev)) { held.add(ev); return; }
    // a copy: a listener that takes itself off while it runs (a gesture ending on an undo) must not make the next
    // one be skipped
    (listeners[ev] || []).slice().forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
  };
  MB.batch = function (fn) {
    batching++;
    try { return fn(); } finally {
      if (!--batching) { const evs = HOLDABLE.filter(ev => held.has(ev)); held.clear(); evs.forEach(ev => MB.emit(ev)); }
    }
  };

  /* ---------- basemaps (no API keys required) ---------- */
  MB.basemaps = {
    osm: { name: 'OpenStreetMap', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
    hot: { name: 'OSM Humanitarian', url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, Tiles style by <a href="https://www.hotosm.org/">HOT</a>' },
    topo: { name: 'OpenTopoMap', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', maxZoom: 17,
      attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)' },
    cartoLight: { name: 'CARTO Light (Positron)', url: 'https://{s}.basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png', maxZoom: 20, keyGroup: 'carto',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>' },
    cartoDark: { name: 'CARTO Dark (Dark Matter)', url: 'https://{s}.basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png', maxZoom: 20, keyGroup: 'carto',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>' },
    cartoVoyager: { name: 'CARTO Voyager', url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', maxZoom: 20, keyGroup: 'carto',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>' },
    esriSat: { name: 'Esri World Imagery', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', maxZoom: 19,
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community' },
    cyclosm: { name: 'CyclOSM', url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', maxZoom: 20,
      attribution: '<a href="https://github.com/cyclosm/cyclosm-cartocss-style/releases">CyclOSM</a> | &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }
  };

  // Built-in providers that need (free) API keys. The key is entered once in the Map & search APIs dialog.
  MB.builtinKeyGroups = {
    carto: { name: 'CARTO Basemaps', param: 'key', signup: 'https://carto.com/basemaps/apikey/',
      note: 'Free key required (tiles are watermarked without one).',
      options: [{ key: 'cartoLabels', label: 'Labels', choices: [['all', 'With labels'], ['nolabels', 'No labels'], ['labels_under', 'Labels under roads (Voyager only)']] }] }
  };
  MB.builtinOption = (k, dflt) => (MB.settings && MB.settings.keys && MB.settings.keys[k]) || dflt;
  MB.builtinKey = group => (MB.settings && MB.settings.keys && MB.settings.keys[group]) || '';

  // A box of ground, as the map library will only take one: two corners of two finite numbers each.
  const realCorners = b => Array.isArray(b) && b.length === 2 &&
    b.every(c => Array.isArray(c) && c.length === 2 && c.every(v => typeof v === 'number' && isFinite(v)));

  // A base map as plain data: its kind, the address template with the key filled in, the options the map library is
  // given, its coverage as plain corners, and what a blended or WMS source needs besides. Nothing of the library is
  // in it, so a tile's address can be worked out without building a layer - which is what the offline areas and the
  // move to the next map library need. buildBaseLayer below is its only caller in the app for now.
  MB.baseMapSpec = function (key) {
    if (key && key.startsWith('custom:')) {
      const p = MB.getProvider && MB.getProvider(key.slice(7));
      if (!p) return null;
      const withKey = u => String(u || '').replace(/\{key\}/g, encodeURIComponent(p.key || ''));
      // subdomains: letters ("abc") as before, or a list ("1 2 3 4", "mt0,mt1": map sources imported from MOBAC).
      // A list comes back as a list of its own, never the user's own array: a spec is read, never written into.
      const subs = s => { const v = (/[\s,]/.test(String(s || '').trim()) ? String(s).trim().split(/[\s,]+/) : (s || 'abc')); return Array.isArray(v) ? v.slice() : v; };
      const url = withKey(p.url);
      const options = { attribution: MB.safeAttribution(p.attribution), maxZoom: +p.maxZoom || 19, subdomains: subs(p.subdomains), crossOrigin: true, keepBuffer: 2, updateWhenZooming: false, updateInterval: 150 };
      if (+p.minZoom > 0) options.minZoom = +p.minZoom;
      if (p.tms) options.tms = true;
      const spec = { kind: 'xyz', url, options };
      // Its coverage: no requests outside. Two corners of two finite numbers each, as the map library demands - a
      // provider's bounds are raw data (an imported file, a project) and anything else would go to the library as it
      // stands, where "a" and "b" for a corner run its own reading of them into the ground.
      if (realCorners(p.bounds)) spec.bounds = p.bounds.map(c => c.slice());
      if (p.type === 'multi' && Array.isArray(p.sublayers) && p.sublayers.length) { // layers blended per tile (mapsources.js)
        spec.kind = 'blended';
        spec.sublayers = p.sublayers.map(s => Object.assign({}, s, { url: withKey(s.url), subdomains: subs(s.subdomains) }));
        spec.alphas = (p.alphas || []).slice();
        options.subdomains = spec.sublayers[0].subdomains; // (the layer's own address is its first sub-layer's)
        return spec;
      }
      if (p.type === 'wms') {
        spec.kind = 'wms';
        Object.assign(options, { layers: p.layers || '', format: p.format || 'image/png', transparent: !!p.transparent, version: p.version || '1.1.1' });
        if (p.styles) options.styles = p.styles;
        spec.crs = p.crs === 'EPSG:4326' ? 'EPSG:4326' : ''; // the projection by name: the library's own object is made in buildBaseLayer
        const extra = MB.mapSources ? MB.mapSources.safeWmsParams(p.wmsParams) : null;
        if (extra) spec.params = extra; // the extra parameters the provider asks with, already sifted (mapsources.js)
        return spec;
      }
      if (+p.tileSize === 512) Object.assign(options, { tileSize: 512, zoomOffset: -1 });
      if (/\{q\}/.test(url)) spec.kind = 'quadkey'; // Bing's quadkey addresses
      return spec;
    }
    // A base map of the app's own, by name - and only a name the list really carries: "constructor" and the rest of
    // Object's own names are not base maps, and answering with one of those made a spec with no address in it.
    const def = Object.prototype.hasOwnProperty.call(MB.basemaps, key) ? MB.basemaps[key] : null;
    if (!def) return null;
    let url = def.url;
    if (def.keyGroup === 'carto') {
      const v = MB.builtinOption('cartoLabels', 'all');
      if (v === 'nolabels') url = url.replace('/light_all/', '/light_nolabels/').replace('/dark_all/', '/dark_nolabels/').replace('/voyager/', '/voyager_nolabels/');
      else if (v === 'labels_under') url = url.replace('/voyager/', '/voyager_labels_under/');
    }
    if (def.keyGroup) {
      const k = MB.builtinKey(def.keyGroup), grp = MB.builtinKeyGroups[def.keyGroup];
      if (k && grp) url += (url.includes('?') ? '&' : '?') + grp.param + '=' + encodeURIComponent(k);
    }
    // keepBuffer keeps a ring of already-loaded tiles around the view so small pans never reload; updateInterval
    // makes new tiles appear sooner while dragging.
    return { kind: 'xyz', url, options: { maxZoom: def.maxZoom, attribution: def.attribution, crossOrigin: true, keepBuffer: 2, updateWhenZooming: false, updateInterval: 150 } };
  };

  const DEFAULT_BASEMAP = 'esriSat';

  // Whether the map can draw that base map at all: only a base map it can work an address out for, which is one
  // with an address template, or a blended source with sublayers that have one. There is no half a base map: a
  // spec that answers no is refused out loud and the default is shown in its place.
  MB.canShowBaseMap = function (spec) {
    return !!spec && !!MB.tileAddress.can(spec);
  };
  // The base map really on screen now: the project's own where it can be drawn, the default where it cannot. What
  // an offline download must fetch - a download of a base map the map is not showing would store tiles of one
  // place while the user is looking at another.
  MB.shownBasemap = function () {
    const key = MB.state.basemap;
    return MB.canShowBaseMap(MB.baseMapSpec(key)) ? key : DEFAULT_BASEMAP;
  };

  // The base map the project asks for. It is the project's own, whether or not this build can draw it: a build with
  // gaps must never quietly write a different base map into the file - a user who opens that project on a release
  // would find the base map changed, and nothing would say why. So the key is kept and saved, the default imagery is
  // shown in its place, and the app says so out loud.
  MB.setBasemap = function (key) {
    let spec = MB.baseMapSpec(key);
    if (!spec) { key = DEFAULT_BASEMAP; spec = MB.baseMapSpec(key); } // no such base map on this device: the default
    // The base map that is already on screen, asked for again (the menu, a project that names the one in use, a
    // provider saved with nothing changed): nothing is rebuilt. Rebuilding would take the tiles off the map and ask
    // for them all again for no reason. The comparison is of the base map as data, so a provider really edited -
    // another address, another key, another zoom range - is a different base map and is built.
    const onScreen = MB.baseLayer && MB.baseLayer.spec;
    if (spec && MB.state.basemap === key && onScreen && JSON.stringify(onScreen) === JSON.stringify(spec)) {
      MB.emit('basemap', key);
      return;
    }
    let shown = spec;
    if (!MB.canShowBaseMap(spec)) {
      shown = MB.baseMapSpec(DEFAULT_BASEMAP);
      MB.toast('This base map has no tile address to ask for. The project keeps it; ' +
        MB.basemaps[DEFAULT_BASEMAP].name + ' is shown in its place.', 6000);
    }
    MB.baseLayer = MB.map.setBaseMap(shown);
    MB.state.basemap = key;
    MB.emit('basemap', key);
    MB.autosave();
  };

  /* ---------- layers ---------- */

  MB.getLayer = id => MB.state.layers.find(l => l.id === id);

  MB.activeLayer = function () {
    return MB.getLayer(MB.state.activeLayerId) || MB.state.layers[MB.state.layers.length - 1] || null;
  };

  MB.createLayer = function (name, opts) {
    opts = opts || {};
    const layer = {
      id: opts.id || MB.uid(),
      name: name || ('Layer ' + (MB.state.layers.length + 1)),
      visible: opts.visible !== false,
      locked: !!opts.locked,
      grouped: !!opts.grouped // its objects selected, moved, resized and deleted together (geometry.js)
    };
    if (Array.isArray(opts.fields) && opts.fields.length) layer.fields = opts.fields.map(String); // fields kept with no value yet (attrtable.js)
    MB.state.layers.push(layer);
    const g = L.featureGroup();
    MB.groups[layer.id] = g;
    if (layer.visible) g.addTo(MB.map);
    if (opts.activate !== false) MB.state.activeLayerId = layer.id;
    MB.applyZOrder();
    MB.emit('layers');
    return layer;
  };

  MB.removeLayer = function (id) {
    const layer = MB.getLayer(id);
    if (!layer) return;
    MB.features.leaveText(f => f.mb.layerId === id); // what was typed is a step of its own: undoing the delete brings it back
    const g = MB.groups[id];
    Object.keys(MB.featureLayers).forEach(fid => {
      const f = MB.featureLayers[fid];
      if (f.mb.layerId === id) MB.removeFeature(fid, { silent: true });
    });
    if (g) { MB.map.removeLayer(g); delete MB.groups[id]; }
    MB.state.layers = MB.state.layers.filter(l => l.id !== id);
    if (!MB.state.layers.length) MB.createLayer('Layer 1');
    if (MB.state.activeLayerId === id) MB.state.activeLayerId = MB.state.layers[MB.state.layers.length - 1].id;
    MB.emit('layers');
    MB.emit('features');
  };

  MB.renameLayer = function (id, name) {
    const layer = MB.getLayer(id);
    if (!layer || !name) return;
    layer.name = name;
    MB.emit('layers');
  };

  MB.setLayerVisible = function (id, visible) {
    const layer = MB.getLayer(id), g = MB.groups[id];
    if (!layer) return;
    if (!visible) MB.features.leaveText(f => f.mb.layerId === id); // while it is still shown (js/features.js)
    layer.visible = !!visible;
    if (visible) { g.addTo(MB.map); MB.applyZOrder(); }
    else {
      MB.dropFromSelection(f => f.mb.layerId === id); // nothing hidden stays selected (Delete would remove it)
      MB.map.removeLayer(g);
    }
    MB.emit('layers');
  };

  MB.setLayerLocked = function (id, locked) {
    const layer = MB.getLayer(id);
    if (!layer) return;
    layer.locked = !!locked;
    // a selected object of the layer stays selected: editable or read only now
    const sel = MB.selected;
    if (sel && sel.mb.layerId === id) { MB.deselect(); MB.selectFeature(sel); }
    MB.emit('layers');
  };

  // Group a layer's objects (or not): a selection of one of them becomes the group's, or back to that object.
  MB.setLayerGrouped = function (id, grouped) {
    const layer = MB.getLayer(id);
    if (!layer) return;
    layer.grouped = !!grouped;
    const sel = MB.selected || Array.from(MB.multi || []).find(f => f.mb.layerId === id);
    if (sel && sel.mb.layerId === id) { MB.deselect(); MB.selectFeature(sel); }
    MB.emit('layers');
  };

  MB.setActiveLayer = function (id) {
    if (!MB.getLayer(id)) return;
    MB.state.activeLayerId = id;
    MB.emit('layers');
  };

  MB.moveLayer = function (id, delta) {
    const arr = MB.state.layers;
    const i = arr.findIndex(l => l.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= arr.length) return;
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    MB.applyZOrder();
    MB.emit('layers');
  };

  // The order the objects are drawn in: the layers bottom to top, and the objects of each in their own order
  // (MB.featureLayers, bottom-most first). It is worked out here and kept as a list, and the list is what the map
  // draws from, object by object (js/mapkit/draw.js, and js/mapkit/html.js for what is drawn as HTML).
  MB.drawOrder = [];
  MB.applyZOrder = function () {
    const byLayer = {};
    Object.keys(MB.featureLayers).forEach(id => { const f = MB.featureLayers[id]; (byLayer[f.mb.layerId] = byLayer[f.mb.layerId] || []).push(f); });
    const order = []; // what is drawn, bottom to top
    MB.state.layers.forEach(l => {
      const g = MB.groups[l.id];
      if (!g || !MB.map.hasLayer(g)) return;
      (byLayer[l.id] || []).forEach(f => { if (MB.map.hasLayer(f)) order.push(f); });
    });
    MB.drawOrder = order;
    if (MB.map && MB.map.setDrawOrder) MB.map.setDrawOrder(order);
  };
  // Once the current task is done: an object just added (drawn, pasted, loaded) joins the order.
  let zPending = false;
  MB.applyZOrderSoon = function () {
    if (zPending) return;
    zPending = true;
    Promise.resolve().then(() => { zPending = false; if (MB.map) MB.applyZOrder(); });
  };

  MB.layerFeatureCount = function (id) {
    let n = 0;
    Object.keys(MB.featureLayers).forEach(fid => { if (MB.featureLayers[fid].mb.layerId === id) n++; });
    return n;
  };

  /* ---------- units ---------- */
  MB.setUnits = function (units) {
    MB.state.units = MB.unitSystems[units] ? units : 'metric';
    MB.emit('units', MB.state.units);
    MB.autosave();
  };
  MB.setCoordFormat = function (f) {
    MB.state.coordFormat = f === 'dm' || f === 'dms' ? f : 'dd';
    MB.emit('units', MB.state.units); // everything that shows coordinates follows
    MB.autosave();
  };
  MB.setShortUnit = function (u) {
    MB.state.shortUnit = u === 'm' ? 'm' : 'ft';
    MB.emit('units', MB.state.units);
    MB.autosave();
  };

  /* ---------- history (undo / redo) ---------- */
  // At most 80 steps, and at most about 64 MB of them (characters of project JSON; a change empties redo, so this is
  // all of them): a large project keeps fewer steps rather than hundreds of megabytes of copies. The current state
  // is always kept.
  const history = { undo: [], redo: [], max: 80, maxChars: 64 * 1024 * 1024 };
  MB.history = history;

  // Which layer the user is working in is no part of the drawing (js/project.js: undo and redo leave it where the
  // user put it), so a step holds it beside its snapshot and not inside it. Two things follow, and both are wanted:
  // a commit that changes nothing but the active layer is no step at all - it would otherwise record one and throw
  // away everything there was to redo - and a step whose own active layer has been taken away still has one to fall
  // back to (undo and redo below put it back before the snapshot is loaded).
  MB.commit = function (label) {
    MB.features.settleDraft(); // a text box that has been written in is part of the project from this step on
    const p = MB.serializeProject({ noView: true });
    const activeLayer = p.activeLayer;
    delete p.activeLayer;
    const json = JSON.stringify(p);
    const top = history.undo[history.undo.length - 1];
    if (top && top.json === json) return;
    history.undo.push({ json, activeLayer, label: label || '' });
    history.redo.length = 0;
    let chars = history.undo.reduce((s, h) => s + h.json.length, 0);
    while (history.undo.length > 1 && (history.undo.length > history.max || chars > history.maxChars)) chars -= history.undo.shift().json.length;
    MB.emit('history');
    MB.autosave();
  };

  MB.resetHistory = function () {
    history.undo.length = 0; history.redo.length = 0;
    MB.commit('initial');
  };

  // A step as a project to load: its snapshot, with the active layer it was taken with put back into it.
  const withActiveLayer = snap => Object.assign(JSON.parse(snap.json), { activeLayer: snap.activeLayer });

  MB.canUndo = () => history.undo.length > 1;
  MB.canRedo = () => history.redo.length > 0;

  MB.undo = function () {
    MB.features.leaveText(); // a text emptied and not left yet is a deletion, and a step like any other
    MB.flushEdits(); // typing not committed yet is a step of its own: undo takes that step back, not the one before it
    if (!MB.canUndo()) return;
    history.redo.push(history.undo.pop());
    const snap = history.undo[history.undo.length - 1];
    MB.loadProject(withActiveLayer(snap), { keepView: true, keepHistory: true });
    MB.emit('history');
    MB.autosave();
  };

  MB.redo = function () {
    MB.features.leaveText();
    MB.flushEdits(); // (a commit of its own empties redo, as any change does: there is nothing to redo after it)
    if (!MB.canRedo()) return;
    const snap = history.redo.pop();
    history.undo.push(snap);
    MB.loadProject(withActiveLayer(snap), { keepView: true, keepHistory: true });
    MB.emit('history');
    MB.autosave();
  };
})(window.MB);
