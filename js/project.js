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
  // An address with a control character inside it - a NUL between its words - is no address at all: no server can be
  // asked for one. A file carrying one is read as carrying no address, so the source it belongs to is left out
  // exactly as one with no address at all is (importDefinitions). A tab or a line break is nothing of the sort: the
  // browser drops those, so the source works on the device it comes from, and here they are taken out (unwrapped).
  const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
  const realUrl = u => typeof u === 'string' && !!unwrapped(u) && !CONTROL.test(unwrapped(u));
  // The /query an ArcGIS layer's address may end with, and the slashes it may trail, cut off by index and not by a
  // pattern: `/\/query.*$/` is retried from every /query in an address with a line break after one, each try
  // reading to the end before it fails - 20,000 of them cost a tenth of a second in a browser and seconds in Node,
  // and they arrive with every project opened. The trailing slashes go the same way: `/\/+$/` has the same shape,
  // which the browsers' engine happens to shortcut and Node's does not, and one rule for both reads better than a
  // pattern saved. (js/datalayers.js cuts /query the same way, for the same reason.)
  // (an endpoint only - one past a layer id, or a last segment that is the word itself - and read as it is
  // written: js/datalayers.js describes the rule, and cuts the addresses it fetches from by the same two steps)
  const LAYER_QUERY = /\/(?:feature|map)server\/\d+\/query/i;
  const cutQuery = s => {
    const after = LAYER_QUERY.exec(s);
    if (after) return s.slice(0, after.index + after[0].length - 6);
    const at = s.search(/\/query(?=[?#]|\/?$)/i);
    return at < 0 ? s : s.slice(0, at);
  };
  const cutSlashes = s => { let end = s.length; while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1; return end === s.length ? s : s.slice(0, end); };
  // URLs compare without line breaks, credentials, a /query suffix or trailing slashes, so a definition on this
  // device (with its key) matches the same one from a file (with the placeholder). Only the scheme and host are
  // case-insensitive: paths and parameters are not, on most servers.
  const normUrl = u => cutSlashes(cutQuery(sanitizeUrl(u))).replace(/^([a-z]+:\/\/[^/?#]*)/i, m => m.toLowerCase());
  const sameUrl = (a, b) => normUrl(a) === normUrl(b);

  // A source still waiting for its key: a {key} in an address of its own, and none given on this device.
  const unfilled = d => !d.key && [d].concat(Array.isArray(d.sublayers) ? d.sublayers : []).some(x => x && /\{key\}/.test(unwrapped(x.url)));
  // Of the sources here that read the same as one in a project, the one it means: with the very address, then with the
  // id it was saved with, then the first. An address with a {key} in it may have been cleaned, and says less than the
  // id: that goes first then. One waiting for its key is never taken where another has its own.
  function theOne(like, url, ids) {
    const ready = like.filter(d => !unfilled(d)), from = ready.length ? ready : like;
    const exact = from.filter(d => withoutLogin(d.url) === withoutLogin(url)), known = list => list.find(d => (ids || []).includes(d.id));
    return (/\{key\}/.test(unwrapped(url)) && known(from)) || known(exact) || exact[0] || known(from) || from[0];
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
  // A blended map's layers, without what is none (a file may hold anything), and the opacity of each still its own.
  function onlyLayers(d) {
    if (!Array.isArray(d.sublayers)) return;
    const real = d.sublayers.map(s => !!s && typeof s === 'object');
    if (Array.isArray(d.alphas)) d.alphas = d.alphas.filter((a, i) => real[i] !== false);
    d.sublayers = d.sublayers.filter((s, i) => real[i]);
  }
  // A definition as it may leave the device: no key field, no credentials in URLs, nor among what a WMS server is
  // asked with besides (there it is known by its name, as in an address, and goes whole).
  function exportable(def) {
    const d = clone(def);
    delete d.key;
    if (d.url) d.url = sanitizeUrl(d.url);
    onlyLayers(d);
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
      // The units and the coordinate format, like the editing settings and the data layers below, belong to a saved
      // project and not to an undo step: undo and redo change the drawing, never a setting the user chose since (see
      // loadProject, which keeps the ones in hand).
      ...(opts.noView ? {} : { units: { system: s.units, shortDistances: s.shortUnit, coordinates: s.coordFormat || 'dd' } }),
      ...(opts.noView ? {} : { editing: { showMeasurements: !!s.showMeasurements, continueDrawing: s.continueDrawing !== false, snapping: s.snapping !== false } }),
      // The active layer is carried by a saved project and by a step of history alike, but an undo or a redo uses the
      // step's only when the layer the user has active is not there after it (see loadProject).
      layers: clone(s.layers), activeLayer: s.activeLayerId,
      features: Object.keys(MB.featureLayers).filter(id => MB.featureLayers[id] !== draft).map(id => MB.serializeFeature(MB.featureLayers[id])),
      svgLibrary: opts.noView ? libraryRefs(s.svgLibrary) : clone(s.svgLibrary), // undo steps: the images by reference
      // Which data layers are switched on is the user's doing, not the drawing's: a step of history carries none
      // (see loadProject again), so an undo never switches one back off.
      ...(opts.noView ? {} : {
        dataSources: Object.keys(s.dataLayers || {}).map(id => {
          const d = datasetById(id), e = s.dataLayers[id];
          if (!d) return null;
          const entry = { uri: d.url, name: d.name, enabled: !!(e === true || (e && e.on)), hidden: (e && Array.isArray(e.off)) ? e.off.slice() : [] };
          if (d.custom) entry.custom = true;
          return entry;
        }).filter(Boolean)
      })
    };
    // The view and the display state belong to a saved project, not to undo snapshots (objects and layers only).
    if (!opts.noView && MB.map) {
      const c = MB.map.getCenter();
      p.savedAt = new Date().toISOString();
      p.view = { lat: c.lat, lng: c.lng, zoom: MB.chosenZoom() };
      // Turned or tilted, the camera comes with the view - and only then, so a project of a flat north-up map is
      // written exactly as it always was, to the byte.
      const cam = MB.map.camera ? MB.map.camera() : { bearing: 0, pitch: 0 };
      const round = v => Math.round(v * 10) / 10;
      if (round(cam.bearing)) p.view.bearing = round(cam.bearing);
      if (round(cam.pitch)) p.view.pitch = round(cam.pitch);
      // Hills change the map's own zoom a little (MB.chosenZoom): with it beside the chosen one the view comes back as it
      // was. An earlier version takes no notice of it.
      const zoom = MB.map.getZoom();
      if (MB.terrain && MB.terrain.threeD && Math.abs(zoom - p.view.zoom) > 1e-6) p.view.groundZoom = zoom;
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
      const terrain = MB.terrain ? MB.terrain.forProject() : null;
      if (terrain) p.terrain = terrain;
      // the defaults for new objects: the color-variation toggle and the styles (a pinned color included)
      p.autoColor = s.autoColor !== false;
      p.defaults = { shape: clone(MB.currentStyle), measure: clone(MB.measureStyle) };
    }
    return withoutCredentials(p);
  };

  MB.isProject = p => !!p && typeof p === 'object' && (p.format === FORMAT || p.app === 'map-builder');

  // What a saved project is made of, as serializeProject and the forms behind its definitions write it: names (a
  // record of those fields), [one] (a list of them), { ... } (each field by its own rule), 0 (as it is: the user's
  // own names, drawing and pictures).
  const TILES = 'type url tileSize format subdomains minZoom maxZoom tms';
  const SOURCES = ['kind uri enabled refreshSeconds'];
  const SAVED = {
    format: 0, schema: 0, generator: 'name version', id: 0, name: 0, savedAt: 0,
    units: 'system shortDistances coordinates', editing: 'showMeasurements continueDrawing snapping',
    layers: ['id name visible locked grouped fields'], activeLayer: 0,
    features: ['id layerId type name style visible locked rotation label zoom showMeasures attrs latlng latlngs radius text svg tak'],
    svgLibrary: 0, view: 'lat lng zoom bearing pitch groundZoom',
    basemap: 'name tiles options ' + RENDERING.join(' '),
    dataSources: ['uri name enabled hidden custom'],
    tileProviders: [TILES + ' id name attribution group layers version styles transparent crs wmsParams bounds sublayers alphas'],
    customDataSources: ['id name url color minZoom point'], dataOpacity: 0,
    liveTraffic: { sources: SOURCES, hiddenTypes: 0, labels: 0, ground: 0 },
    vesselTraffic: { sources: SOURCES, hiddenTypes: 0, labels: 0, stationary: 0 },
    drones: 'connection uri enabled labels trails', placeLabels: 'countries cities marine',
    magneticDeclination: 'enabled', mgrsGrid: 'enabled', latlonGrid: 'enabled', gridLabels: 0, terrain: 'relief threeD',
    autoColor: 0, defaults: 'shape measure'
  };
  function only(v, rule) {
    if (!rule || v == null) return v;
    if (Array.isArray(rule)) return (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object').map(x => only(x, rule[0]));
    if (typeof v !== 'object') return undefined;
    const names = typeof rule === 'string' ? rule.split(' ') : Object.keys(rule);
    return Object.fromEntries(Object.keys(v).filter(k => names.includes(k)).map(k => [k, only(v[k], rule[k])]));
  }

  /* A stored project as it may be written to a file without being opened first (js/app.js: with no map there is
   * nothing to open it on). Opening a project and saving it again is what lifts an old one to today's schema, drops
   * what no save writes and takes the credentials out; this does all three to the stored copy itself. */
  MB.projectForFile = function (p) {
    const out = only(migrate(p), SAVED);
    const definitions = list => list.filter(d => realUrl(d.url));
    const address = u => (realUrl(u) ? u : '');
    const clean = o => { if ('uri' in o) o.uri = address(o.uri); };
    if (out.tileProviders) {
      out.tileProviders = definitions(out.tileProviders);
      out.tileProviders.forEach(d => { onlyLayers(d); if (d.sublayers) d.sublayers = only(d.sublayers, [TILES]); });
    }
    if (out.customDataSources) out.customDataSources = definitions(out.customDataSources);
    // Which TAK event an object is, is those two fields and nothing else, each a string within the lengths
    // MB.cot allows - the same check MB.addFeature makes when one is opened (js/features.js, takRef).
    const lim = (MB.cot && MB.cot.LIMITS) || { uid: 128, type: 64 };
    const takOf = t => (t && typeof t === 'object' && typeof t.uid === 'string' && typeof t.type === 'string'
      && t.uid && t.uid.length <= lim.uid && t.type && t.type.length <= lim.type ? { uid: t.uid, type: t.type } : undefined);
    (out.features || []).forEach(f => { if (f && 'tak' in f) { const t = takOf(f.tak); if (t) f.tak = t; else delete f.tak; } });
    [out.dataSources, out.liveTraffic && out.liveTraffic.sources, out.vesselTraffic && out.vesselTraffic.sources].forEach(list => (list || []).forEach(clean));
    if (out.drones) clean(out.drones);
    const b = out.basemap;
    if (b) {
      b.tiles = address(b.tiles);
      // only the options a project may carry: the settings they come from hold the API keys as well
      const opts = b.options, declared = declaredOptions();
      if (opts) b.options = Object.fromEntries(Object.keys(opts).filter(k => declared[k] && declared[k].includes(opts[k])).map(k => [k, opts[k]]));
    }
    return withoutCredentials(out);
  };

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
      onlyLayers(d);
      if (Array.isArray(d.sublayers)) d.sublayers.forEach(s => { if (s.url) s.url = withoutLogin(s.url); });
      return d;
    };
    // (one here that still waits for its key does not stand in the way of one that brings it)
    const has = (mine, d) => !!mine && (!unfilled(mine) || unfilled(d));
    let changed = false, basemap = false;
    (p.tileProviders || []).forEach(x => {
      if (!x || !realUrl(x.url)) return; // (one with a control character in it is no address: see realUrl)
      const d = given(x);
      if (has(providerLike(d, [d.id]), d)) return;
      if (!d.id || MB.getProvider(d.id)) d.id = MB.uid();
      st.providers.push(d); changed = basemap = true;
    });
    (p.customDataSources || []).forEach(c => {
      if (!c || !realUrl(c.url)) return;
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
    const wasActive = MB.state.activeLayerId; // which layer the user had active (MB.clearAll forgets it)
    MB.clearAll();
    const units = p.units || {}, ed = p.editing || {};
    Object.assign(MB.state, {
      // a file without an id (an older version's) becomes a project of its own; undo keeps the open one's
      projectId: typeof p.id === 'string' && p.id ? p.id : (opts.keepHistory ? MB.state.projectId : MB.uid()),
      projectName: p.name || 'Untitled map',
      // The units and the coordinate format a project carries. Undo and redo (opts.keepHistory) keep the ones in
      // hand, as they do the editing settings below: a step of history is the drawing, and taking a step back must
      // not put back the units the user has changed since - nor save them that way afterwards.
      units: opts.keepHistory ? MB.state.units : (MB.unitSystems[units.system] ? units.system : 'metric'),
      shortUnit: opts.keepHistory ? MB.state.shortUnit : (units.shortDistances === 'm' ? 'm' : 'ft'),
      coordFormat: opts.keepHistory ? (MB.state.coordFormat || 'dd') : (units.coordinates === 'dm' || units.coordinates === 'dms' ? units.coordinates : 'dd'),
      // The editing settings a project carries. Undo and redo (opts.keepHistory) keep the ones in hand: a step of
      // history is the drawing, and taking a step back must not re-tick a box the user unticked since. A project
      // opened or switched to still brings its own.
      showMeasurements: opts.keepHistory ? !!MB.state.showMeasurements : !!ed.showMeasurements,
      continueDrawing: opts.keepHistory ? MB.state.continueDrawing !== false : ed.continueDrawing !== false,
      snapping: opts.keepHistory ? MB.state.snapping !== false : ed.snapping !== false,
      autoColor: p.autoColor === undefined ? (opts.keepHistory ? MB.state.autoColor : true) : p.autoColor !== false, // undo leaves the preference alone
      svgLibrary: libraryData(p.svgLibrary || {}),
      // Which data layers are switched on is the user's own doing: undo and redo keep it, a project brings its own.
      dataLayers: opts.keepHistory ? (MB.state.dataLayers || {}) : {},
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
      // relief shading and 3D terrain: a project without the field has none; undo snapshots carry none and leave it alone
      terrain: opts.keepHistory && MB.state.terrain ? MB.state.terrain : (MB.terrain ? MB.terrain.fromProject(p.terrain) : { relief: false, threeD: false }),
      gridLabels: p.gridLabels === 'center' || p.gridLabels === 'edges' ? p.gridLabels : (opts.keepHistory ? MB.state.gridLabels : 'edges')
    });
    if (p.defaults && typeof p.defaults === 'object') {
      if (p.defaults.shape && typeof p.defaults.shape === 'object') MB.currentStyle = Object.assign(clone(MB.defaultStyle), p.defaults.shape);
      if (p.defaults.measure && typeof p.defaults.measure === 'object') MB.measureStyle = Object.assign(clone(MB.defaultMeasureStyle), p.defaults.measure);
    }
    const rebuild = importDefinitions(p); // before datasets and the base map: the project may carry what they refer to
    if (!opts.keepHistory) { // (a step of history carries none of these, and must not switch a layer off)
      (p.dataSources || []).forEach(e => {
        const d = e && datasetByUrl(e.uri, e.custom);
        if (d) MB.state.dataLayers[d.id] = { on: !!e.enabled, off: Array.isArray(e.hidden) ? e.hidden.slice() : [] };
      });
    }
    (p.layers || []).forEach(l => MB.createLayer(l.name, { id: l.id, visible: l.visible, locked: l.locked, grouped: l.grouped, fields: l.fields, activate: false }));
    if (!MB.state.layers.length) MB.createLayer('Layer 1');
    // Which layer is active is where the user is working, not part of the drawing: undo and redo (opts.keepHistory)
    // leave it where the user put it, as they do the units and the editing settings above. A step still carries one,
    // because a step can take the active layer away (its creation undone, its deletion redone) and then the step's
    // own is the layer to go back to. A project opened or switched to brings its own, as it always did.
    const want = opts.keepHistory && MB.getLayer(wasActive) ? wasActive : p.activeLayer;
    MB.state.activeLayerId = MB.getLayer(want) ? want : MB.state.layers[MB.state.layers.length - 1].id;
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
      if (!opts.keepView && v && MB.map && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Number.isFinite(v.zoom)) {
        MB.map.setView([v.lat, v.lng], v.zoom);
        // A view that says nothing about the camera is a flat north-up one: a project saved before the map could
        // turn, and every project of a map that was not turned.
        if (MB.map.setCamera) MB.map.setCamera({ bearing: Number.isFinite(v.bearing) ? v.bearing : 0, pitch: Number.isFinite(v.pitch) ? v.pitch : 0 });
        // (however far from the chosen zoom: a map turned to face a mountainside close by is levels nearer. Flat again it has the chosen one)
        if (v.pitch > 0 && Number.isFinite(v.groundZoom) && MB.state.terrain.threeD && v.groundZoom >= MB.map.getMinZoom() && v.groundZoom <= MB.map.getMaxZoom()) MB.map.setGroundZoom(v.groundZoom);
      }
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
      view: v.view, tileProviders: (d.providers || []).slice(), customDataSources: (d.dataServices || []).slice()
    };
    // A definition the file names but does not carry (the autosaves of 0.2.0 and before had none) is this device's
    // own, and goes with the project as a save sends it: another device would have nothing to look the name up in.
    const carry = (list, def) => { if (def && !list.some(x => x.id === def.id)) list.push(exportable(def)); return def; };
    // A custom layer id is resolved from the file's own definitions first: the same id on this device may be another service.
    const carried = id => out.customDataSources.find(x => 'custom:' + x.id === id);
    out.dataSources = Object.keys(v.dataLayers || {}).map(id => {
      const e = v.dataLayers[id], def = carried(id) || datasetById(id);
      if (def && def.custom) carry(out.customDataSources, (MB.settings.dataServices || []).find(c => 'custom:' + c.id === id));
      if (!def || !def.url) return null;
      const entry = { uri: def.url, name: def.name || id, enabled: !!(e === true || (e && e.on)), hidden: (e && Array.isArray(e.off)) ? e.off : [] };
      if (id.startsWith('custom:')) entry.custom = true;
      return entry;
    }).filter(Boolean);
    if (v.basemap) {
      let ref = null;
      if (MB.basemaps[v.basemap]) ref = { name: MB.basemaps[v.basemap].name, tiles: MB.basemaps[v.basemap].url };
      else if (v.basemap.startsWith('custom:')) {
        const id = v.basemap.slice(7), p = out.tileProviders.find(x => x.id === id) || carry(out.tileProviders, MB.getProvider(id));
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
