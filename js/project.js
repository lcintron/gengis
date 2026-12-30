/* GenGIS - the project file: format "gengis-project", schema 2.
 * Everything a project refers to is named by what it is, not by this build's internal names, so a file stays
 * readable as the app evolves: data sources by their service URL, the base map by its tile URL, live-traffic
 * sources by their site or receiver address. Definitions a project needs (custom tile providers, custom ArcGIS
 * layers) travel inside it, without API keys. Files written by earlier versions (schema 1, "map-builder") are
 * migrated on open; a file from a newer schema is opened as far as it is understood.
 *
 * Changing the format: bump SCHEMA, write the new shape in serializeProject(), and add a step to migrate() that
 * lifts the previous schema to the new one. Older steps stay, so any old file is lifted step by step.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const FORMAT = 'gengis-project';
  const SCHEMA = 2;
  MB.PROJECT_FORMAT = FORMAT;
  MB.PROJECT_SCHEMA = SCHEMA;
  MB.PROJECT_EXT = '.gengis';      // a project saved on the computer (the desktop app opens these when double-clicked)
  MB.CLOUD_EXT = '.gengis.json';   // a project's file in OneDrive or Google Drive (as it always was)
  MB.isProjectFileName = name => /\.gengis(\.json)?$/i.test(String(name || '')); // .gengis, or the older .gengis.json

  const clone = v => MB.deepClone(v);

  // Credentials never leave the device. An API key inside a URL (a query parameter or user:password@) is replaced
  // by the {key} placeholder, which the app fills from the key stored on the device; the recipient enters their own.
  // Whole names, whatever their case and with "-", "_" or nothing between their words (mapkey: MAP_KEY, map-key...).
  const SECRET_NAMES = new Set(['key', 'apikey', 'xapikey', 'authkey', 'mapkey', 'subscriptionkey', 'token', 'accesstoken', 'authtoken', 'idtoken',
    'auth', 'authorization', 'signature', 'sig', 'secret', 'clientsecret', 'appid', 'ticket', 'session', 'sessionid',
    'password', 'passwd', 'pass', 'pwd']);
  const decoded = v => { try { return decodeURIComponent(v); } catch (e) { return v; } }; // names may be percent-encoded
  // (spaces too: the indentation of a file that wraps its lines, around a name or in the middle of it)
  const isSecret = name => SECRET_NAMES.has(decoded(name).toLowerCase().replace(/[-_\s]/g, ''));
  // An address as the browser reads it: a tab or a line break in it is no part of it (a file that wraps its lines).
  // Everything here reads an address this way first: a credential's name may be the word that is broken in two.
  const unwrapped = u => String(u || '').replace(/[\t\n\r]+/g, '').trim();
  // user:password@ goes whatever precedes the authority: a scheme, a protocol-relative "//", or nothing
  const withoutLogin = u => unwrapped(u).replace(/^((?:[a-z][a-z0-9+.-]*:)?\/\/|)[^/?#@]+@/i, '$1');
  function sanitizeUrl(u) {
    const s = withoutLogin(u);
    const q = s.indexOf('?');
    if (q < 0) return s;
    const params = s.slice(q + 1).split('&').map(part => { const i = part.indexOf('='); const name = i < 0 ? part : part.slice(0, i); return isSecret(name) ? name + '={key}' : part; });
    return s.slice(0, q) + '?' + params.join('&');
  }
  MB.sanitizeUrl = sanitizeUrl;
  // URLs compare without credentials, a /query suffix or trailing slashes, so a definition on this device (with
  // its key) matches the same one from a file (with the placeholder). Only the scheme and host are case-insensitive:
  // paths and parameters are not, on most servers.
  const normUrl = u => sanitizeUrl(u).replace(/\/query.*$/i, '').replace(/\/+$/, '').replace(/^([a-z]+:\/\/[^/?#]*)/i, m => m.toLowerCase());
  const sameUrl = (a, b) => normUrl(a) === normUrl(b);

  // A source still waiting for its key: a {key} in an address of its own, and none given on this device.
  const unfilled = d => !d.key && [d].concat(Array.isArray(d.sublayers) ? d.sublayers : []).some(x => x && /\{key\}/.test(x.url));
  // Of the sources here that read the same as one in a project, the one it means: with the very address, then with the
  // id it was saved with, then the first. One waiting for its key is never taken where another has its own.
  function theOne(like, url, ids) {
    const ready = like.filter(d => !unfilled(d)), from = ready.length ? ready : like;
    const exact = from.filter(d => withoutLogin(d.url) === withoutLogin(url)), known = list => list.find(d => (ids || []).includes(d.id));
    return known(exact) || exact[0] || known(from) || from[0];
  }

  /* ---------- what the app knows, by URI ---------- */

  // Dataset definitions: the built-in catalog plus this device's custom ArcGIS layers.
  function datasets() {
    const custom = ((MB.settings && MB.settings.dataServices) || []).map(c => ({ id: 'custom:' + c.id, name: c.name, url: c.url, custom: true }));
    return (MB.dataCatalog || []).map(d => ({ id: d.id, name: d.name, url: d.url })).concat(custom);
  }
  // A custom layer may point at the same service as a built-in dataset (to style it differently): an entry says
  // which of the two it is for, and both keep their own toggle.
  const datasetByUrl = (url, custom) => { const like = datasets().filter(d => sameUrl(d.url, url)); return theOne(like.filter(d => !!d.custom === !!custom), url) || theOne(like, url); };
  const datasetById = id => datasets().find(d => d.id === id);

  // Custom tile providers are told apart by what decides how their tiles are fetched and placed: URL, WMS layers,
  // type, tile size and format. Two providers with one URL and different tile sizes are two providers.
  const RENDERING = ['type', 'layers', 'tileSize', 'format'];
  const renderingOf = p => RENDERING.map(k => String(p[k] == null || p[k] === '' ? { type: 'xyz', tileSize: 256, format: 'image/png' }[k] || '' : p[k])).join('|');
  const sameProvider = (a, b) => sameUrl(a.url, b.url) && renderingOf(a) === renderingOf(b);
  const providerLike = (def, ids) => theOne((MB.settings.providers || []).filter(p => sameProvider(p, def)), def.url, ids);

  // The declared basemap options and their valid choices: the only settings keys a project may carry or set.
  function declaredOptions() {
    const out = Object.create(null); // a file's option names are looked up here: no inherited names (toString) must match
    Object.keys(MB.builtinKeyGroups || {}).forEach(g => (MB.builtinKeyGroups[g].options || []).forEach(o => { out[o.key] = o.choices.map(c => c[0]); }));
    return out;
  }
  function basemapOptions() {
    const out = {}, declared = declaredOptions();
    Object.keys(declared).forEach(k => { out[k] = MB.builtinOption(k, declared[k][0]); });
    return out;
  }
  // A definition as it may leave the device: no key field, no credentials in URLs, nor among what a WMS server is
  // asked with besides (there it is known by its name, as in an address, and goes whole).
  function exportable(def) {
    const d = clone(def);
    delete d.key;
    if (d.url) d.url = sanitizeUrl(d.url);
    if (Array.isArray(d.sublayers)) d.sublayers = d.sublayers.map(s => Object.assign({}, s, { url: sanitizeUrl(s.url) })); // a blended map's layers
    if (d.wmsParams) d.wmsParams = Object.fromEntries(Object.entries(d.wmsParams).filter(([k]) => !isSecret(k)));
    return d;
  }
  // A project as it may leave the device: every address in it is cleaned here, and nowhere else - for a save
  // (serializeProject), and for one an earlier version stored that goes out as it stands (js/cloudsync.js). A new
  // address in a project belongs in here.
  function withoutCredentials(p) {
    if (!p || typeof p !== 'object') return p;
    const out = Object.assign({}, p), record = o => !!o && typeof o === 'object';
    const change = (o, k, fn) => { if (record(o) && k in o) o[k] = fn(o[k]); };
    const each = fn => list => (Array.isArray(list) ? list.map(o => (record(o) ? fn(o) : o)) : list);
    const cleaned = k => o => { if (!record(o)) return o; const c = Object.assign({}, o); change(c, k, sanitizeUrl); return c; };
    const sources = o => { if (!record(o)) return o; const c = Object.assign({}, o); change(c, 'sources', each(cleaned('uri'))); return c; };
    change(out, 'basemap', cleaned('tiles'));
    change(out, 'tileProviders', each(exportable));
    change(out, 'customDataSources', each(exportable));
    change(out, 'dataSources', each(cleaned('uri')));
    change(out, 'liveTraffic', sources);
    change(out, 'vesselTraffic', sources);
    change(out, 'drones', cleaned('uri'));
    return out;
  }
  MB.withoutCredentials = withoutCredentials;

  // The base map in use -> { name, tiles, layers?, options }
  function basemapRef(key) {
    const ref = { name: key, tiles: '', options: basemapOptions() };
    if (MB.basemaps[key]) { ref.name = MB.basemaps[key].name; ref.tiles = MB.basemaps[key].url; }
    else if (key && key.startsWith('custom:')) {
      const p = MB.getProvider(key.slice(7));
      if (p) { ref.name = p.name; ref.tiles = p.url; RENDERING.forEach(k => { if (p[k] != null && p[k] !== '') ref[k] = p[k]; }); }
    }
    return ref;
  }
  // A saved reference -> the key the app uses, or null when the base map is not known here. defs: the definitions saved
  // with it, by whose id it is told from others that read the same.
  function basemapKey(ref, defs) {
    if (!ref || !ref.tiles) return null;
    const builtin = Object.keys(MB.basemaps).find(k => sameUrl(MB.basemaps[k].url, ref.tiles));
    if (builtin) return builtin;
    const p = providerLike(Object.assign({}, ref, { url: ref.tiles }), (defs || []).map(d => d && d.id));
    return p ? 'custom:' + p.id : null;
  }

  function trafficRef() {
    if (!MB.adsb) return undefined;
    const cf = MB.adsb.conf();
    return {
      sources: MB.adsb.sources.map(s => {
        const c = MB.adsb.srcConf(s.id);
        return s.kind === 'receiver' ? { kind: 'receiver', uri: c.url || '', enabled: !!c.on, refreshSeconds: c.interval }
          : { uri: s.site, enabled: !!c.on, refreshSeconds: c.interval };
      }),
      hiddenTypes: cf.off.slice(), labels: !!cf.labels, ground: !!cf.ground
    };
  }

  /* ---------- writing ---------- */

  // The image library in undo steps: each image's data kept once, for the session, under its id, and left out of the
  // steps (a picture is hundreds of KB, and every change is a step); the steps hold the rest. A step that is loaded
  // gets the data back. Files and saves carry the data, as before.
  const imageData = {};
  function libraryRefs(lib) {
    const out = {};
    Object.keys(lib || {}).forEach(id => {
      const e = Object.assign({}, lib[id]);
      if (e.dataUrl) { imageData[id] = e.dataUrl; delete e.dataUrl; e.dataRef = true; }
      out[id] = e;
    });
    return out;
  }
  function libraryData(lib) {
    Object.keys(lib).forEach(id => {
      const e = lib[id];
      if (e && e.dataRef) { if (imageData[id]) e.dataUrl = imageData[id]; delete e.dataRef; }
    });
    return lib;
  }

  MB.serializeProject = function (opts) {
    opts = opts || {};
    const s = MB.state;
    // A text box the user is still writing in is no part of the project yet: saves, uploads and exports leave it
    // out, and the commit that follows the first character takes it in, so nothing is ever saved that no undo step
    // holds (js/features.js, js/store.js).
    const draft = MB.features.draft();
    const p = {
      format: FORMAT, schema: SCHEMA, generator: { name: MB.APP.name, version: MB.APP.version },
      id: s.projectId, // which project this is: its saved copy on a device follows it (optional; older files have none)
      name: s.projectName,
      units: { system: s.units, shortDistances: s.shortUnit, coordinates: s.coordFormat || 'dd' },
      editing: { showMeasurements: !!s.showMeasurements, continueDrawing: s.continueDrawing !== false, snapping: s.snapping !== false },
      layers: clone(s.layers), activeLayer: s.activeLayerId,
      features: Object.keys(MB.featureLayers).filter(id => MB.featureLayers[id] !== draft).map(id => MB.serializeFeature(MB.featureLayers[id])),
      svgLibrary: opts.noView ? libraryRefs(s.svgLibrary) : clone(s.svgLibrary), // undo steps: the images by reference
      dataSources: Object.keys(s.dataLayers || {}).map(id => {
        const d = datasetById(id), e = s.dataLayers[id];
        if (!d) return null;
        const entry = { uri: d.url, name: d.name, enabled: !!(e === true || (e && e.on)), hidden: (e && Array.isArray(e.off)) ? e.off.slice() : [] };
        if (d.custom) entry.custom = true;
        return entry;
      }).filter(Boolean)
    };
    // The view and the display state belong to a saved project, not to undo snapshots (objects and layers only).
    if (!opts.noView && MB.map) {
      const c = MB.map.getCenter();
      p.savedAt = new Date().toISOString();
      p.view = { lat: c.lat, lng: c.lng, zoom: MB.map.getZoom() };
      p.basemap = basemapRef(s.basemap);
      // only the definitions this project uses, and nothing secret in them
      const prov = s.basemap && s.basemap.startsWith('custom:') ? MB.getProvider(s.basemap.slice(7)) : null;
      p.tileProviders = prov ? [prov] : [];
      p.customDataSources = (MB.settings.dataServices || []).filter(c => s.dataLayers && s.dataLayers['custom:' + c.id]);
      p.dataOpacity = MB.data ? MB.data.settings.opacity : 1;
      p.liveTraffic = trafficRef();
      p.vesselTraffic = vesselRef();
      p.drones = droneRef();
      p.placeLabels = Object.assign({}, s.placeLabels);
      p.magneticDeclination = { enabled: !!(s.declination && s.declination.on) };
      p.mgrsGrid = { enabled: !!(s.mgrsGrid && s.mgrsGrid.on) };
      p.latlonGrid = { enabled: !!(s.latlonGrid && s.latlonGrid.on) };
      p.gridLabels = s.gridLabels === 'center' ? 'center' : 'edges';
      // the defaults for new objects: the color-variation toggle and the styles (a pinned color included)
      p.autoColor = s.autoColor !== false;
      p.defaults = { shape: clone(MB.currentStyle), measure: clone(MB.measureStyle) };
    }
    return withoutCredentials(p);
  };

  MB.isProject = p => !!p && typeof p === 'object' && (p.format === FORMAT || p.app === 'map-builder');

  /* ---------- reading ---------- */

  // Add the definitions a project carries when this device lacks them. Existing ones (which may hold an API key)
  // are kept. Returns true when the base map has to be rebuilt.
  function importDefinitions(p) {
    const st = MB.settings;
    // With the addresses and the parameters as they stand in the file: one of an earlier version may need the
    // credential in them, its map goes on working here, and no save writes it again. (A key field is no part of a file,
    // and a name:password@ is refused by the browser.)
    const given = def => {
      const d = clone(def);
      delete d.key;
      d.url = withoutLogin(d.url);
      if (Array.isArray(d.sublayers)) d.sublayers.forEach(s => { if (s && s.url) s.url = withoutLogin(s.url); });
      return d;
    };
    // (one here that still waits for its key does not stand in the way of one that brings it)
    const has = (mine, d) => !!mine && (!unfilled(mine) || unfilled(d));
    let changed = false, basemap = false;
    (p.tileProviders || []).forEach(x => {
      if (!x || !x.url) return;
      const d = given(x);
      if (has(providerLike(d, [d.id]), d)) return;
      if (!d.id || MB.getProvider(d.id)) d.id = MB.uid();
      st.providers.push(d); changed = basemap = true;
    });
    (p.customDataSources || []).forEach(c => {
      if (!c || !c.url) return;
      st.dataServices = st.dataServices || [];
      const d = given(c);
      if (has(theOne(st.dataServices.filter(x => sameUrl(x.url, d.url)), d.url, [d.id]), d)) return;
      if (!d.id || st.dataServices.some(x => x.id === d.id)) d.id = MB.uid();
      st.dataServices.push(d); changed = true;
    });
    // only declared options with a valid choice: settings.keys also holds the API keys, which a file must not touch
    const opts = (p.basemap && p.basemap.options) || {}, declared = declaredOptions();
    Object.keys(opts).forEach(k => { if (declared[k] && declared[k].includes(opts[k]) && st.keys[k] !== opts[k]) { st.keys[k] = opts[k]; changed = basemap = true; } });
    if (changed) MB.saveSettings(); // also announces 'providers': the basemap list and custom datasets follow
    return basemap;
  }

  function applyTraffic(t) {
    if (!MB.adsb || !t || typeof t !== 'object') return;
    const cf = MB.adsb.conf();
    const mine = cf.sources.dump1090 && cf.sources.dump1090.url; // a receiver address set on this device stays
    (t.sources || []).forEach(src => {
      if (!src) return;
      const def = src.kind === 'receiver' ? MB.adsb.sources.find(s => s.kind === 'receiver') : MB.adsb.sources.find(s => s.site && sameUrl(s.site, src.uri));
      if (!def) return;
      const c = MB.adsb.srcConf(def.id);
      c.on = !!src.enabled;
      if (def.intervals.includes(+src.refreshSeconds)) c.interval = +src.refreshSeconds;
      if (def.kind === 'receiver' && !mine && src.uri) c.url = String(src.uri);
    });
    if (Array.isArray(t.hiddenTypes)) cf.off = t.hiddenTypes.filter(k => MB.adsb.types[k]);
    if (typeof t.labels === 'boolean') cf.labels = t.labels;
    if (typeof t.ground === 'boolean') cf.ground = t.ground;
    MB.saveSettings();
    MB.adsb.applyConf();
  }

  // Live vessel traffic (AIS): which sources are on, and the display options. The aisstream.io key stays on the device.
  function vesselRef() {
    if (!MB.ais) return undefined;
    const cf = MB.ais.conf();
    return {
      sources: MB.ais.sources.map(s => {
        const c = MB.ais.srcConf(s.id);
        return s.kind === 'receiver' ? { kind: 'receiver', uri: c.url || '', enabled: !!c.on, refreshSeconds: c.interval }
          : { uri: s.site, enabled: !!c.on };
      }),
      hiddenTypes: cf.off.slice(), labels: !!cf.labels, stationary: !!cf.stationary
    };
  }

  function applyVessels(t) {
    if (!MB.ais || !t || typeof t !== 'object') return;
    const cf = MB.ais.conf();
    const rx = MB.ais.sources.find(s => s.kind === 'receiver');
    const mine = rx && cf.sources[rx.id] && cf.sources[rx.id].url; // a receiver address set on this device stays
    (t.sources || []).forEach(src => {
      if (!src) return;
      const def = src.kind === 'receiver' ? rx : MB.ais.sources.find(s => s.site && sameUrl(s.site, src.uri));
      if (!def) return;
      const c = MB.ais.srcConf(def.id);
      c.on = !!src.enabled;
      if (def.intervals && def.intervals.includes(+src.refreshSeconds)) c.interval = +src.refreshSeconds;
      if (def.kind === 'receiver' && !mine && src.uri) c.url = String(src.uri);
    });
    if (Array.isArray(t.hiddenTypes)) cf.off = t.hiddenTypes.filter(k => MB.ais.types[k]);
    if (typeof t.labels === 'boolean') cf.labels = t.labels;
    if (typeof t.stationary === 'boolean') cf.stationary = t.stationary;
    MB.saveSettings();
    MB.ais.applyConf();
  }

  // Live drones (MAVLink): the connection and the display options.
  function droneRef() {
    if (!MB.mavlink) return undefined;
    const cf = MB.mavlink.conf();
    return { connection: cf.kind, uri: cf.url || '', enabled: !!cf.on, labels: !!cf.labels, trails: !!cf.trails };
  }

  function applyDrones(t) {
    if (!MB.mavlink || !t || typeof t !== 'object') return;
    const cf = MB.mavlink.conf();
    const k = MB.mavlink.kinds[t.connection], here = !!k && (!k.desktop || !!window.gengisDesktop), mine = !!cf.url;
    if (!mine && here && typeof t.uri === 'string' && (t.uri || t.connection === 'listen')) { cf.kind = t.connection; cf.url = t.uri; } // a server set on this device stays (listening needs no address)
    cf.on = !!t.enabled && (here || mine); // a connection only the desktop app can open stays off in a web page
    if (typeof t.labels === 'boolean') cf.labels = t.labels;
    if (typeof t.trails === 'boolean') cf.trails = t.trails;
    MB.saveSettings();
    MB.mavlink.applyConf();
  }

  function placeLabels(v, keep) {
    const def = { countries: true, cities: true, marine: true };
    if (!v || typeof v !== 'object') return keep && MB.state.placeLabels ? MB.state.placeLabels : def;
    Object.keys(def).forEach(k => { if (typeof v[k] === 'boolean') def[k] = v[k]; });
    return def;
  }

  // Every object of the project rebuilt: one redraw of the layers and objects at the end (MB.batch), and nothing
  // decided for a text box taken off the map and put up again in between (MB.features.rebuild).
  MB.loadProject = (p, opts) => MB.features.rebuild(() => MB.batch(() => loadProject(p, opts)));
  function loadProject(p, opts) {
    opts = opts || {};
    p = migrate(p || {});
    MB.clearAll();
    const units = p.units || {}, ed = p.editing || {};
    Object.assign(MB.state, {
      // a file without an id (an older version's) becomes a project of its own; undo keeps the open one's
      projectId: typeof p.id === 'string' && p.id ? p.id : (opts.keepHistory ? MB.state.projectId : MB.uid()),
      projectName: p.name || 'Untitled map',
      units: MB.unitSystems[units.system] ? units.system : 'metric',
      shortUnit: units.shortDistances === 'm' ? 'm' : 'ft',
      coordFormat: units.coordinates === 'dm' || units.coordinates === 'dms' ? units.coordinates : 'dd',
      showMeasurements: !!ed.showMeasurements,
      continueDrawing: ed.continueDrawing !== false,
      snapping: ed.snapping !== false,
      autoColor: p.autoColor === undefined ? (opts.keepHistory ? MB.state.autoColor : true) : p.autoColor !== false, // undo leaves the preference alone
      svgLibrary: libraryData(p.svgLibrary || {}),
      dataLayers: {},
      // place names: on unless the project turned them off; undo snapshots carry none and leave them alone
      placeLabels: placeLabels(p.placeLabels, opts.keepHistory),
      // magnetic declination: as the project left it; undo snapshots carry none and leave it alone
      declination: p.magneticDeclination && typeof p.magneticDeclination === 'object' ? { on: !!p.magneticDeclination.enabled }
        : (opts.keepHistory && MB.state.declination ? MB.state.declination : { on: false }),
      // the MGRS grid overlay, the same way
      mgrsGrid: p.mgrsGrid && typeof p.mgrsGrid === 'object' ? { on: !!p.mgrsGrid.enabled }
        : (opts.keepHistory && MB.state.mgrsGrid ? MB.state.mgrsGrid : { on: false }),
      latlonGrid: p.latlonGrid && typeof p.latlonGrid === 'object' ? { on: !!p.latlonGrid.enabled }
        : (opts.keepHistory && MB.state.latlonGrid ? MB.state.latlonGrid : { on: false }),
      gridLabels: p.gridLabels === 'center' || p.gridLabels === 'edges' ? p.gridLabels : (opts.keepHistory ? MB.state.gridLabels : 'edges')
    });
    if (p.defaults && typeof p.defaults === 'object') {
      if (p.defaults.shape && typeof p.defaults.shape === 'object') MB.currentStyle = Object.assign(clone(MB.defaultStyle), p.defaults.shape);
      if (p.defaults.measure && typeof p.defaults.measure === 'object') MB.measureStyle = Object.assign(clone(MB.defaultMeasureStyle), p.defaults.measure);
    }
    const rebuild = importDefinitions(p); // before datasets and the base map: the project may carry what they refer to
    (p.dataSources || []).forEach(e => {
      const d = e && datasetByUrl(e.uri, e.custom);
      if (d) MB.state.dataLayers[d.id] = { on: !!e.enabled, off: Array.isArray(e.hidden) ? e.hidden.slice() : [] };
    });
    (p.layers || []).forEach(l => MB.createLayer(l.name, { id: l.id, visible: l.visible, locked: l.locked, grouped: l.grouped, fields: l.fields, activate: false }));
    if (!MB.state.layers.length) MB.createLayer('Layer 1');
    MB.state.activeLayerId = MB.getLayer(p.activeLayer) ? p.activeLayer : MB.state.layers[MB.state.layers.length - 1].id;
    (p.features || []).forEach(f => { try { MB.restoreFeature(f); } catch (e) { console.warn('Could not restore feature', f, e); } });
    MB.applyZOrder();
    // What comes with the project besides its objects (base map, data opacity, live sources, the view). Each on its
    // own: one that fails is warned about and the others still apply, and the project is announced either way (the
    // events below are what the rest of the app, the save and the title follow).
    const extra = (what, fn) => { try { fn(); } catch (e) { console.warn('Could not apply the project: ' + what, e); } };
    extra('base map', () => {
      const key = basemapKey(p.basemap, p.tileProviders);
      if (key && MB.map && (rebuild || key !== MB.state.basemap)) MB.setBasemap(key);
    });
    extra('data opacity', () => {
      if (!(MB.data && typeof p.dataOpacity === 'number' && isFinite(p.dataOpacity))) return;
      // only the opacity: the other data settings are device preferences, and before start-up the module holds defaults
      const opacity = Math.min(1, Math.max(0.1, p.dataOpacity));
      MB.data.settings.opacity = opacity;
      MB.settings.data = Object.assign({}, MB.settings.data, { opacity });
      MB.saveSettings();
      MB.data.applyOpacity();
    });
    extra('live traffic', () => { if (p.liveTraffic) applyTraffic(p.liveTraffic); });
    extra('vessel traffic', () => { if (p.vesselTraffic) applyVessels(p.vesselTraffic); });
    extra('drones', () => { if (p.drones) applyDrones(p.drones); });
    extra('view', () => { // (a view that is not numbers is no view: the map stays where it is)
      const v = p.view;
      if (!opts.keepView && v && MB.map && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Number.isFinite(v.zoom)) MB.map.setView([v.lat, v.lng], v.zoom);
    });
    MB.emit('units', MB.state.units);
    MB.emit('layers');
    MB.emit('features');
    MB.emit('project');
    // (a project opened, whole: not a step of undo or redo, which opens the project it already is)
    if (!opts.keepHistory) { MB.resetHistory(); MB.emit('project-opened'); }
  }

  MB.newProject = function () {
    MB.loadProject({ format: FORMAT, schema: SCHEMA, name: 'Untitled map', units: { system: MB.state.units, shortDistances: MB.state.shortUnit, coordinates: MB.state.coordFormat },
      layers: [{ id: MB.uid(), name: 'Layer 1', visible: true, locked: false }] }, { keepView: true });
  };

  /* ---------- migration ---------- */

  function migrate(p) {
    if (p.format === FORMAT) {
      if (+p.schema > SCHEMA) console.warn(`Project schema ${p.schema} is newer than this version understands (${SCHEMA}); opening what it can.`);
      return p;
    }
    if (p.app === 'map-builder') return fromSchema1(p);
    throw new Error('Not a GenGIS project');
  }

  // Schema 1 ("map-builder", through GenGIS 0.2.0) named things by this build's internal keys and kept the
  // display state under `display`.
  function fromSchema1(v) {
    const d = v.display || {};
    const out = {
      format: FORMAT, schema: SCHEMA, generator: { name: v.appName || 'GenGIS', version: v.appVersion || '' },
      name: v.projectName, units: { system: v.units, shortDistances: v.shortUnit },
      editing: { showMeasurements: !!v.showMeasurements, continueDrawing: v.continueDrawing !== false, snapping: v.snapping !== false },
      layers: v.layers || [], activeLayer: v.activeLayerId, features: v.features || [], svgLibrary: v.svgLibrary || {},
      view: v.view, tileProviders: d.providers || [], customDataSources: d.dataServices || []
    };
    // A custom layer id is resolved from the file's own definitions first: the same id on this device may be another service.
    const carried = id => out.customDataSources.find(x => 'custom:' + x.id === id);
    out.dataSources = Object.keys(v.dataLayers || {}).map(id => {
      const e = v.dataLayers[id], def = carried(id) || datasetById(id);
      if (!def || !def.url) return null;
      const entry = { uri: def.url, name: def.name || id, enabled: !!(e === true || (e && e.on)), hidden: (e && Array.isArray(e.off)) ? e.off : [] };
      if (id.startsWith('custom:')) entry.custom = true;
      return entry;
    }).filter(Boolean);
    if (v.basemap) {
      let ref = null;
      if (MB.basemaps[v.basemap]) ref = { name: MB.basemaps[v.basemap].name, tiles: MB.basemaps[v.basemap].url };
      else if (v.basemap.startsWith('custom:')) {
        const id = v.basemap.slice(7), p = out.tileProviders.find(x => x.id === id) || MB.getProvider(id);
        if (p) { ref = { name: p.name, tiles: p.url }; RENDERING.forEach(k => { if (p[k] != null && p[k] !== '') ref[k] = p[k]; }); }
      }
      if (ref) { ref.options = d.basemapOptions || {}; out.basemap = ref; }
    }
    if (typeof d.dataOpacity === 'number') out.dataOpacity = d.dataOpacity;
    if (v.autoColor !== undefined) out.autoColor = v.autoColor !== false;
    if (v.shapeStyle || v.measureStyle) out.defaults = { shape: v.shapeStyle, measure: v.measureStyle };
    if (d.adsb && MB.adsb) {
      const srcs = d.adsb.sources || {};
      out.liveTraffic = {
        sources: MB.adsb.sources.map(s => { const c = srcs[s.id] || {}; return s.kind === 'receiver' ? { kind: 'receiver', uri: c.url || '', enabled: !!c.on, refreshSeconds: c.interval } : { uri: s.site, enabled: !!c.on, refreshSeconds: c.interval }; }),
        hiddenTypes: d.adsb.off || [], labels: d.adsb.labels !== false, ground: d.adsb.ground !== false
      };
    }
    return out;
  }
})(window.MB);
