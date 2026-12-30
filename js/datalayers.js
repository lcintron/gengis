/* GenGIS - external data layers (FAA UAS Data Delivery System + any ArcGIS Feature Service)
 * - queries ArcGIS Feature Services by bounding box (0.5 degree cells), paged, GeoJSON output
 * - caches cells in IndexedDB; re-checks each service's lastEditDate and invalidates the cache when the data changed
 * - renders below the user's own layers, with hover labels and click popups
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;
  const FAA = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/';
  const CELL = 0.5;            // degrees
  const MAX_CELLS = 24;        // refuse to load when the view spans more cells than this (a dataset's maxCells: its own)
  const MAX_CACHED_LAYERS = 80; // in-memory cells kept per dataset (LRU)
  const CACHE_REV = 2;          // part of every stored cell's key; bump when what a cell holds changes (2: detail follows the zoom)
  // Detail follows the zoom. The FAA polygons carry thousands of vertices each at 10 cm precision: far more than
  // can be seen until zoomed right in, and every vertex is re-projected on each zoom step. Tolerances are in
  // degrees (0.0005 is about 55 m), each under half a pixel across its zoom range; full detail from zoom 17.
  // Cells grow as detail drops: a query costs the same share of the service's quota whatever it returns, so zoomed
  // out it is better to ask for a few large areas than many small ones.
  const DETAIL = [{ maxZoom: 9, offset: 0.0005, cellSize: 2 }, { maxZoom: 12, offset: 0.0001, cellSize: 1 }, { maxZoom: 16, offset: 0.00001 }, { offset: 0 }];
  const MAX_ACTIVE = 6;         // queries in flight at once

  /* ---------- styles ---------- */
  const CEIL = [[0, '#d7263d'], [50, '#f46036'], [100, '#f7b32b'], [200, '#9bc53d'], [300, '#5bc0eb'], [400, '#2e86de']];
  function ceilingColor(c) {
    c = +c;
    if (isNaN(c)) return '#888';
    let col = CEIL[CEIL.length - 1][1];
    for (const [v, k] of CEIL) if (c <= v) { col = k; break; }
    return col;
  }
  const ceilingStyle = p => { const col = ceilingColor(p.CEILING); return { color: col, weight: 1, opacity: .9, fillColor: col, fillOpacity: .2 }; };
  function ceilingBucket(c) {
    c = +c;
    if (isNaN(c)) return 400;
    for (const [v] of CEIL) if (c <= v) return v;
    return 400;
  }
  // Airspace as on the FAA's VFR sectional charts: blue and magenta; solid for Class B and C, dashed for Class D and
  // surface Class E, a vignette (a band fading inward) for Class E with a floor above the surface (magenta: 700 ft AGL,
  // blue: 1,200 ft AGL or higher), a thin line for the Mode C veil, and a comb (ticks on the inner side) for special
  // use airspace (blue: prohibited, restricted, warning, danger; magenta: MOA, alert). The vignette and comb are
  // drawn by the data renderer (band: in a style).
  const BLUE = '#2c6bd1', MAGENTA = '#b23a7e';
  const CLASS_STYLE = {
    B: { color: BLUE, weight: 3, fillColor: BLUE, fillOpacity: .05 },
    C: { color: MAGENTA, weight: 3, fillColor: MAGENTA, fillOpacity: .05 },
    D: { color: BLUE, weight: 2, dashArray: '8,5', fillColor: BLUE, fillOpacity: .04 },
    ESFC: { color: MAGENTA, weight: 2, dashArray: '8,5', fillColor: MAGENTA, fillOpacity: .03 },
    E700: { color: MAGENTA, weight: .8, opacity: .55, fillOpacity: 0, band: 'vignette' },
    E1200: { color: BLUE, weight: .8, opacity: .55, fillOpacity: 0, band: 'vignette' },
    MODEC: { color: MAGENTA, weight: 1.2, fillOpacity: 0 }
  };
  // Which of those an area is: its class, and for Class E its floor (the surface, 700 ft, or higher).
  function classKind(p) {
    const c = String(p.CLASS || '').trim().toUpperCase();
    if (c === 'E') { const lo = +p.LOWER_VAL; return !(lo > 0) ? 'ESFC' : (lo === 700 ? 'E700' : 'E1200'); }
    if (String(p.LOCAL_TYPE || '').trim().toUpperCase() === 'MODE C') return 'MODEC';
    return c;
  }
  const classStyle = p => Object.assign({ opacity: .9 }, CLASS_STYLE[classKind(p)] || { color: '#888', weight: 1, fillOpacity: .03 });
  const comb = (color, fill) => ({ color, weight: 1.5, fillColor: color, fillOpacity: fill, band: 'comb' });
  const SUA_STYLE = {
    P: comb(BLUE, .08), R: comb(BLUE, .05), W: comb(BLUE, .03), D: comb(BLUE, .03),
    MOA: comb(MAGENTA, .03), A: comb(MAGENTA, .03),
    NSA: { color: MAGENTA, weight: 4, dashArray: '10,8', fillColor: MAGENTA, fillOpacity: .04 }
  };
  const suaStyle = p => Object.assign({ opacity: .9 }, SUA_STYLE[(p.TYPE_CODE || '').trim().toUpperCase()] || { color: '#888', fillColor: '#888', fillOpacity: .05, weight: 1 });
  const solid = (color, fill) => () => ({ color, weight: 2, opacity: .95, fillColor: color, fillOpacity: fill == null ? .18 : fill });
  const hatched = (color) => () => ({ color, weight: 2, opacity: .95, dashArray: '6,3', fillColor: color, fillOpacity: .22 });

  const feetDesc = p => [p.LOWER_DESC, p.UPPER_DESC].filter(Boolean).join(' – ');

  // An airspace floor or ceiling as charted: SFC, 1,200 ft MSL, 700 ft AGL, FL180, unlimited. -9998 stands for a
  // limit that is not a number (unlimited, by NOTAM, the airspace above); one the code does not name is left out.
  function altitude(v, uom, code) {
    code = String(code || '').toUpperCase(); uom = String(uom || '').toUpperCase();
    if (code === 'UNLTD') return 'unlimited';
    if (code === 'BYNOTAM') return 'by NOTAM';
    if (v == null || v === '' || +v < 0) return '';
    if (code === 'SFC' && !+v) return 'SFC';
    if (uom === 'FL' || code === 'STD') return 'FL' + v;
    return Number(v).toLocaleString('en-US') + ' ft ' + (code === 'SFC' ? 'AGL' : (code || 'MSL'));
  }
  const floorOf = p => altitude(p.LOWER_VAL, p.LOWER_UOM, p.LOWER_CODE);
  const ceilingOf = p => altitude(p.UPPER_VAL, p.UPPER_UOM, p.UPPER_CODE);
  const altRange = p => { const lo = floorOf(p), hi = ceilingOf(p); return lo && hi ? lo + ' – ' + hi : (hi ? 'up to ' + hi : (lo ? 'from ' + lo : '')); };
  const cap = s => String(s).toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

  /* ---------- catalog ---------- */
  const ESRI = 'https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/';
  // A border: a light line on a dark casing (buildBorders draws the casing under it), seen on imagery and light maps.
  const boundaryStyle = (color, weight, dash) => () => ({ color, weight, opacity: .95, fill: false, dashArray: dash || null, lineJoin: 'round',
    casing: { color: '#0b1118', weight: weight + 2.5, opacity: .55 } });
  // A simplification tolerance (degrees) of half a pixel at zoom z, at latitudes up to about 55 degrees: what the
  // eye cannot tell from the full outline. The FAA layers keep to the same budget (DETAIL).
  const halfPx = z => 0.5 * 360 / (256 * Math.pow(2, z)) * Math.cos(55 * Math.PI / 180);

  MB.dataSources = {
    faa: { name: 'FAA UAS Data Delivery System', url: 'https://udds-faa.opendata.arcgis.com/', note: 'Live FAA airspace and UAS data for the visible area, cached on this device. Informational only.' },
    custom: { name: 'ArcGIS layers', url: '', note: '' }
  };

  // Subset rows: [key, label, color, chart symbol of its swatch]
  const CLASS_ITEMS = [['B', 'Class B', BLUE, 'solid'], ['C', 'Class C', MAGENTA, 'solid'], ['D', 'Class D', BLUE, 'dashed'],
    ['ESFC', 'Class E from the surface', MAGENTA, 'dashed'], ['E700', 'Class E from 700 ft AGL', MAGENTA, 'vignette'],
    ['E1200', 'Class E from 1,200 ft AGL or higher', BLUE, 'vignette'], ['MODEC', 'Mode C veil (30 NM)', MAGENTA, 'line']];
  const SUA_ITEMS = [['P', 'Prohibited (P)', BLUE, 'comb'], ['R', 'Restricted (R)', BLUE, 'comb'], ['W', 'Warning (W)', BLUE, 'comb'],
    ['D', 'Danger (D)', BLUE, 'comb'], ['MOA', 'Military Operations Area', MAGENTA, 'comb'], ['A', 'Alert (A)', MAGENTA, 'comb'],
    ['NSA', 'National Security Area', MAGENTA, 'dashed-wide']];

  MB.dataCatalog = [
    // Both boundary layers draw borders only: the edges two neighbours share. A coastline is never traced (the base
    // map draws its own, and a boundary dataset's coast is tens to hundreds of meters off it, up to kilometers for
    // the simplified world countries). With the coast gone, the simplified world countries are good enough at every
    // zoom: their land borders are as close as the detailed data's, and their polygons take in lakes, so borders
    // across lakes (US-Canada) are kept. The state outlines stop at the shore: borders across water are not there.
    // Borders are shown at every zoom and for any view: they come from Esri's services (not the FAA's metered
    // quota) and are cached, so a wide view may take up to 200 cells (the whole world is 162 at their 20 degrees).
    { id: 'countries', group: 'Boundaries', name: 'Country borders', minZoom: 0, maxCells: 200, defaultOn: true, rev: 1,
      borders: p => p.COUNTRY || '',
      levels: [{ maxZoom: 4, whole: true, offset: halfPx(4) }, { maxZoom: 7, cellSize: 20, offset: halfPx(7) }, { cellSize: 10, offset: 0 }],
      url: ESRI + 'World_Countries_(Generalized)/FeatureServer/0', style: boundaryStyle('#ffffff', 2),
      label: p => p.COUNTRY || '', fields: ['COUNTRY', 'ISO', 'COUNTRYAFF'], legend: [['Country border', '#ffffff']], desc: 'Esri Living Atlas. Land borders at every zoom; coastlines are left to the base map.' },
    { id: 'admin1', group: 'Boundaries', name: 'State / province borders', minZoom: 0, maxCells: 200, defaultOn: true, rev: 1,
      borders: p => (p.NAME || '') + '|' + (p.COUNTRY || ''),
      levels: [{ maxZoom: 3, whole: true, offset: halfPx(3) }, { maxZoom: 5, cellSize: 20, offset: halfPx(5) }, { maxZoom: 7, cellSize: 10, offset: halfPx(7) }, { cellSize: 5, offset: 0 }],
      url: ESRI + 'World_Administrative_Divisions/FeatureServer/0', style: boundaryStyle('#d6dde8', 1.4, '6,4'),
      label: p => p.NAME || '', fields: ['NAME', 'COUNTRY', 'ADMINTYPE', 'ISO_CODE', 'AUTONOMOUS', 'DISPUTED'], legend: [['State / province border (dashed)', '#d6dde8']],
      desc: 'States, provinces, regions: land borders at every zoom, full detail from zoom 8.' },
    { id: 'fria', group: 'Remote ID', name: 'FAA-Recognized Identification Areas (FRIA)', minZoom: 7, cellSize: 1,
      source: 'faa', url: FAA + 'FAA_Recognized_Identification_Areas/FeatureServer/0', style: solid('#2ecc71', .25),
      label: p => p.title || p.orgName || 'FRIA', fields: ['title', 'orgName', 'address1', 'city', 'state', 'zipcode', 'startDate', 'endDate', 'refNumber'],
      legend: [['FRIA', '#2ecc71']], desc: 'Fly without Remote ID (VLOS).' },
    { id: 'uasfm', group: 'LAANC', name: 'UAS Facility Map (LAANC ceilings)', minZoom: 8,
      // 1° cells at zoom 8-9 (a phone's view is some 3 by 4 of them, a desktop's up to 60), half a degree closer in
      levels: [{ maxZoom: 9, cellSize: 1 }, { cellSize: CELL }], maxCells: 64,
      rev: 1, // cells stored when every zoom used half-degree cells under the same keys are fetched again
      source: 'faa', url: FAA + 'FAA_UAS_FacilityMap_Data/FeatureServer/0', style: ceilingStyle,
      tiled: true, // grid squares that cover the area edge to edge: a point is in one of them
      label: p => `Ceiling ${p.CEILING} ${p.UNIT || 'ft'} AGL${p.APT1_NAME ? ' · ' + p.APT1_NAME : ''}`,
      fields: ['CEILING', 'UNIT', 'APT1_NAME', 'APT1_FAAID', 'APT1_LAANC', 'APT2_NAME', 'APT2_FAAID', 'AIRSPACE_1', 'AIRSPACE_2', 'MAP_EFF', 'LAST_EDIT'],
      legend: CEIL.map(([v, c]) => [v + ' ft', c]), desc: 'LAANC ceilings, ft AGL. 0 ft: coordination required.',
      subsets: { key: p => String(ceilingBucket(p.CEILING)), items: CEIL.map(([v, c]) => [String(v), v + ' ft', c]) } },
    { id: 'classAirspace', group: 'Airspace', name: 'Class B / C / D / E airspace', minZoom: 7, levels: DETAIL,
      source: 'faa', url: FAA + 'Class_Airspace/FeatureServer/0', style: classStyle,
      // A Class B or C is several sectors (shelves) with the same name: the sector and its floor tell them apart.
      label: p => [p.CLASS ? 'Class ' + p.CLASS : (p.LOCAL_TYPE || 'Airspace'), p.NAME || '', p.SECTOR ? cap(p.SECTOR) : '', altRange(p)].filter(Boolean).join(' · '),
      fields: ['NAME', 'CLASS', 'SECTOR', 'LOCAL_TYPE', 'LOWER_DESC', 'UPPER_DESC', 'ICAO_ID', 'COMM_NAME', 'WKHR_RMK'],
      queryFields: ['LOWER_VAL', 'LOWER_UOM', 'LOWER_CODE', 'UPPER_VAL', 'UPPER_UOM', 'UPPER_CODE'],
      rows: p => [['Floor', floorOf(p)], ['Ceiling', ceilingOf(p)]],
      rev: 1, // cells stored before the altitudes were requested are fetched again
      legend: CLASS_ITEMS.map(i => i.slice(1)), desc: 'Drawn as on VFR sectional charts.',
      subsets: { key: classKind, items: CLASS_ITEMS, other: 'Other classes' } },
    { id: 'sua', group: 'Airspace', name: 'Special Use Airspace (R, W, MOA, A, NSA)', minZoom: 6, levels: DETAIL,
      source: 'faa', url: FAA + 'Special_Use_Airspace/FeatureServer/0', style: suaStyle,
      // an area can be several parts with the same name at other altitudes (R-2934: from the surface, and above 1,200 ft)
      label: p => [`${p.NAME || ''} (${p.TYPE_CODE || ''})`, altRange(p)].filter(Boolean).join(' · '), fields: ['NAME', 'TYPE_CODE', 'LOWER_DESC', 'UPPER_DESC', 'TIMESOFUSE', 'CONT_AGENT', 'COMM_NAME', 'REMARKS'],
      queryFields: ['LOWER_VAL', 'LOWER_UOM', 'LOWER_CODE', 'UPPER_VAL', 'UPPER_UOM', 'UPPER_CODE'],
      rows: p => [['Floor', floorOf(p)], ['Ceiling', ceilingOf(p)]],
      rev: 1,
      legend: SUA_ITEMS.map(i => i.slice(1)), desc: 'Drawn as on VFR sectional charts.',
      subsets: { key: p => (p.TYPE_CODE || '').trim().toUpperCase(), items: SUA_ITEMS, other: 'Other types' } },
    { id: 'prohibited', group: 'Airspace', name: 'Prohibited Areas', minZoom: 6, levels: DETAIL,
      source: 'faa', url: FAA + 'Prohibited_Areas/FeatureServer/0', style: () => Object.assign({ opacity: .9 }, SUA_STYLE.P),
      label: p => `${p.NAME || 'Prohibited'} ${feetDesc(p)}`, fields: ['NAME', 'LOWER_DESC', 'UPPER_DESC', 'TIMESOFUSE', 'CONT_AGENT', 'REMARKS'], legend: [['Prohibited', BLUE, 'comb']] },
    { id: 'nsufr', group: 'UAS restrictions', name: 'National Security UAS Flight Restrictions (full-time)', minZoom: 7, levels: DETAIL,
      source: 'faa', url: FAA + 'DoD_Mar_13/FeatureServer/0', style: hatched('#e53935'),
      label: p => `${String(p.Facility || '').trim() || p.Base || 'NSUFR'} · ${p.Floor || 'SFC'}–${p.Ceiling || '400 ft'}`, fields: ['Facility', 'Base', 'Branch', 'Proponent', 'Reason', 'Floor', 'Ceiling', 'FAA_ID', 'State', 'POC'],
      legend: [['NSUFR 24/7', '#e53935']], desc: 'No UAS, surface to 400 ft AGL, 24/7.' },
    { id: 'nsufrPart', group: 'UAS restrictions', name: 'National Security UAS Flight Restrictions (part-time)', minZoom: 7, levels: DETAIL,
      source: 'faa', url: FAA + 'Part_Time_National_Security_UAS_Flight_Restrictions/FeatureServer/0', style: hatched('#fb8c00'),
      label: p => `${String(p.Facility || '').trim() || p.Base || 'Part-time NSUFR'} · ${p.ALERTYPE || ''}`, fields: ['Facility', 'Base', 'Reason', 'Floor', 'Ceiling', 'ALERTYPE', 'ACTIVETIME', 'ENDTIME', 'ADVISENOTE', 'FAA_ID'],
      legend: [['Part-time NSUFR', '#fb8c00']], desc: 'Active during announced periods.',
      subsets: { key: p => (p.ALERTYPE || '').trim() ? 'alert' : 'none', items: [['alert', 'With an active alert / schedule', '#fb8c00'], ['none', 'No current alert', '#fb8c00']] } },
    { id: 'nsufrPending', group: 'UAS restrictions', name: 'Pending National Security UAS Flight Restrictions', minZoom: 7, levels: DETAIL,
      source: 'faa', url: FAA + 'UAS_NSR_Pending/FeatureServer/0', style: hatched('#8e24aa'),
      label: p => `${String(p.Facility || '').trim() || p.Base || 'Pending NSUFR'}`, fields: ['Facility', 'Base', 'Branch', 'Reason', 'Floor', 'Ceiling', 'FAA_ID'], legend: [['Pending NSUFR', '#8e24aa']] },
    { id: 'ndaTfr', group: 'UAS restrictions', name: 'National Defense Airspace TFR areas', minZoom: 7, levels: DETAIL,
      source: 'faa', url: FAA + 'National_Defense_Airspace_TFR_Areas/FeatureServer/0', style: hatched('#6d4c41'),
      label: p => p.NAME || 'NDA TFR', fields: ['NAME', 'TYPE_CODE', 'LOCAL_TYPE', 'WKHR_RMK', 'CITY', 'STATE'], legend: [['NDA TFR', '#6d4c41']] },
    { id: 'recSites', group: 'Sites', name: 'Recreational Flyer Fixed Sites', minZoom: 8, levels: DETAIL,
      source: 'faa', url: FAA + 'Recreational_Flyer_Fixed_Sites/FeatureServer/0', style: solid('#00897b', .2),
      label: p => `${p.SITE_NAME || 'Fixed site'} · ceiling ${p.CEILING || '?'} ${p.UNIT || 'ft'}`, fields: ['SITE_NAME', 'SITE_ID', 'CEILING', 'UNIT', 'CITY', 'STATE', 'POC'], legend: [['Fixed site', '#00897b']] },
    { id: 'stadiums', group: 'Sites', name: 'Stadiums (3 NM TFR during events)', minZoom: 7, cellSize: 1, point: true,
      source: 'faa', url: FAA + 'Stadiums/FeatureServer/0', style: () => ({ radius: 6, color: '#fff', weight: 1.5, fillColor: '#ef6c00', fillOpacity: .95 }),
      icon: () => stadiumIcon(), iconSize: 22,
      label: p => p.NAME || 'Stadium', fields: ['NAME', 'CITY', 'STATE', 'STATUS_CODE'], legend: [['Stadium', '#ef6c00']], desc: '3 NM TFR during major events.' },
    { id: 'airports', group: 'Sites', name: 'Airports', minZoom: 9, cellSize: 1, point: true,
      source: 'faa', url: FAA + 'US_Airport/FeatureServer/0',
      style: p => {
        const priv = p.PRIVATEUSE === 'Y' || p.PRIVATEUSE === 1 || p.PRIVATEUSE === '1';
        const towered = !priv && MB.freqs && MB.freqs.index && MB.freqs.hasTower(p);
        return { radius: towered ? 6 : 5, color: '#fff', weight: 1.2, fillColor: priv ? '#78909c' : (towered ? '#1f5fd6' : '#c2185b'), fillOpacity: .95 };
      },
      // Sectional-chart conventions: blue = towered, magenta = non-towered, grey = private; H = heliport, anchor = seaplane base.
      icon: p => airportIcon(p), iconSize: 22,
      label: p => `${p.NAME || ''} (${p.IDENT || p.ICAO_ID || ''})`, fields: ['NAME', 'IDENT', 'ICAO_ID', 'TYPE_CODE', 'ELEVATION', 'PRIVATEUSE', 'OPERSTATUS', 'SERVCITY', 'STATE'],
      legend: [['Towered', '#1f5fd6'], ['Non-towered', '#c2185b'], ['Private', '#78909c'], ['H = heliport', '#c2185b']],
      subsets: { key: p => (p.PRIVATEUSE === 'Y' || p.PRIVATEUSE === 1 || p.PRIVATEUSE === '1') ? 'private' : 'public', items: [['public', 'Public use', '#37474f'], ['private', 'Private use', '#78909c']] },
      popupExtra: p => MB.freqs.ensure().then(() => MB.freqs.popupHtml(p)),
      onEnable: () => MB.freqs.ensure(), extraStatus: () => MB.freqs.statusLine(),
      desc: 'Click for radio frequencies. Chart colors: blue towered, magenta non-towered.' }
  ];

  /* ---------- IndexedDB (with in-memory fallback) ---------- */
  const DB = {
    name: 'map-builder-data', db: null, mem: { cells: new Map(), meta: new Map() },
    open() {
      if (this.db) return Promise.resolve(this.db);
      if (!window.indexedDB) return Promise.resolve(null);
      return new Promise(res => {
        const r = indexedDB.open(this.name, 1);
        r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('cells')) d.createObjectStore('cells'); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta'); };
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => res(null);
      });
    },
    async req(store, mode, fn) {
      const db = await this.open();
      if (!db) return null;
      return new Promise((res, rej) => {
        const t = db.transaction(store, mode);
        const q = fn(t.objectStore(store));
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    },
    async get(store, key) { const db = await this.open(); if (!db) return this.mem[store].get(key); return this.req(store, 'readonly', s => s.get(key)); },
    async set(store, key, val) { const db = await this.open(); if (!db) { this.mem[store].set(key, val); return; } return this.req(store, 'readwrite', s => s.put(val, key)); },
    async del(store, key) { const db = await this.open(); if (!db) { this.mem[store].delete(key); return; } return this.req(store, 'readwrite', s => s.delete(key)); },
    async keys(store) { const db = await this.open(); if (!db) return Array.from(this.mem[store].keys()); return this.req(store, 'readonly', s => s.getAllKeys()); },
    async clear(store) { const db = await this.open(); if (!db) { this.mem[store].clear(); return; } return this.req(store, 'readwrite', s => s.clear()); }
  };

  /* ---------- credits ----------
   * A dataset puts its credit on the map when it is switched on and takes that very text back when it is switched
   * off, so the credits name only what is drawn. The map's credits control counts each text, so a credit several
   * datasets share (the FAA layers, the two border overlays) stays up until the last of them is off.
   * A service the user added is credited with what the service itself declares (copyrightText in its layer
   * metadata), or, until that arrives or when it declares nothing, with the name the user gave it (or the host it
   * came from, for one a project file brought in unnamed): never with the FAA's. That text comes from a remote
   * server or from a project file, so it goes on the map as its words alone and never as markup. */
  const CREDIT = {
    faa: '<a href="https://udds-faa.opendata.arcgis.com/" target="_blank" rel="noopener">FAA UDDS</a>',
    esri: 'Boundaries &copy; Esri'
  };
  // Characters that are not words: the C0 and C1 controls, the zero-width ones, and the direction embeddings,
  // overrides and isolates - with those a remote text could reorder the whole one-line credits strip, the base map's
  // own required credit included. The plain left-to-right and right-to-left marks are not among them: they belong in
  // a right-to-left name, and the <bdi> below already keeps the text's direction to itself.
  const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060\u2066-\u2069]/g;
  // Whitespace as a word break, the next line (U+0085) with it: it is a C1 control, so the clean-up below would
  // otherwise drop it and join the words it separates.
  const SPACES = /[\s\u0085]+/g;
  // Characters with no glyph of their own that the clean-up leaves in place: the direction marks, the joiners, the
  // format, filler and variation characters and the blanks that are not whitespace - inside text that does have
  // something to show they stay where they are (a direction mark belongs in a right-to-left name, a joiner inside
  // an emoji), but text made of nothing else shows a reader nothing, and a run of them at either end would crowd
  // the words out of the 60 characters below. This is Unicode's own Default_Ignorable_Code_Point set written out,
  // with whitespace, the braille blank and the object replacement character: asking for the property by name
  // (\p{...}) is read only by engines from 2018 on, and an unknown property escape is a syntax error - which would
  // take this whole file down on an older browser rather than show one credit differently.
  const UNSEEN = /[\s\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\ufffc\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u;
  // The run of them a text begins with, matched from the start alone: a greedy run with nothing after it is read
  // once and never retried. There is deliberately no pattern for the run a text *ends* with - one anchored at the
  // end over a class like this is tried again from every position inside a long run of these characters, each try
  // scanning to the end before it fails, so a remote service's 30 kB of joiners took seconds of the page's time.
  // The end is walked back over its own run instead (trimEnds below).
  const UNSEEN_FRONT = new RegExp('^(?:' + UNSEEN.source + ')+', 'u');
  // The plain direction marks. They say which way the neutral characters beside them run, so one of them at the
  // edge of a credit is doing a job that the <bdi> around it cannot do for it: the <bdi> keeps the credit's
  // direction from reaching the rest of the strip, but inside the credit a mark at the edge is what decides whether
  // the words either side of it change places. One at each end is kept where the text had one there; the rest of
  // the run goes, so no run of them can crowd the words out of what is shown.
  // Which one of a run is kept is the one the Unicode bidirectional algorithm reads: at the front the FIRST of the
  // run, because a mark is a strong character and the first strong character of an isolate sets its direction (P2,
  // P3) - a run of left-to-right marks before a right-to-left one still reads left to right; at the end the first
  // of that run as well, because it is the strong character the neutrals before it are weighed against (N1, N2),
  // and the marks beyond it govern nothing.
  const MARKS = '\u200e\u200f';
  // The first direction mark of a run (-1 for none).
  const firstMark = run => { const a = run.indexOf(MARKS[0]), b = run.indexOf(MARKS[1]); return a < 0 ? b : b < 0 ? a : Math.min(a, b); };
  const SHOWN = 60;   // characters of such a credit on the map: the base map's own has to stay in view beside it
  // The first n characters of a text, counted in characters and not in code units, so a pair is never cut in half -
  // and read no further than it has to be, however long the text is.
  const cut = (s, n) => {
    const some = [];
    for (const ch of s) { some.push(ch); if (some.length > n) break; }
    return some.length > n ? some.slice(0, n - 1).join('') + '…' : s;
  };
  const urlHost = u => { try { return new URL(u).hostname; } catch (e) { return ''; } };
  // The /query an ArcGIS layer's address may end with, cut off by index: `/\/query.*$/` is retried from every
  // /query in an address that has a line break after one - a project file can carry such a thing - and each try
  // reads to the end before it fails, which costs seconds on a text of a few tens of thousands of them. The search
  // below cannot be retried that way (a literal and a one-character look-ahead), and it reads the address as it is
  // written: lower-casing it first moves the letters of an address that holds a capital dotted I (U+0130 becomes
  // two code units), and the cut would land inside a word.
  // What is cut is a query endpoint, and only that. Two ways of knowing one, in this order:
  //  - after a layer: an ArcGIS address names its service kind and then the layer ("/FeatureServer/0", "/MapServer/3"),
  //    and everything past that layer is an endpoint of it, so a segment there that begins with "query" takes the
  //    rest with it - "/query", "/query/x", "/queryRelatedRecords", "/queryAttachments", whatever follows;
  //  - with no layer named (a service address, or one from somewhere else altogether): a last segment that is the
  //    word itself, with nothing after it but a query string, a fragment or one slash.
  // A name before the service kind is a name and never an endpoint: "Query_Results/FeatureServer/0",
  // "Hosted/Query/FeatureServer/0", "query_points/MapServer/3" are addresses as they stand, and cutting there - as
  // one pattern over the whole address used to - left nothing of the service to fetch.
  // (js/project.js cuts both the same way for the addresses it compares.)
  const LAYER_QUERY = /\/(?:feature|map)server\/\d+\/query/i; // the layer id, then an endpoint whose name begins with it
  const cutQuery = s => {
    const after = LAYER_QUERY.exec(s);
    if (after) return s.slice(0, after.index + after[0].length - 6); // back to the slash before "query"
    const at = s.search(/\/query(?=[?#]|\/?$)/i);
    return at < 0 ? s : s.slice(0, at);
  };
  // Remote or project-file words as a credit: cleaned, cut and escaped, inside one element of the app's own. The
  // <bdi> keeps the text's writing direction to itself, and it keeps the credits control - which counts its texts
  // as the keys of a plain object - from losing a credit that happens to read "constructor" or "__proto__".
  // (whitespace becomes a space before the rest is dropped: a tab or a newline inside a name is a word break, not
  // a character to delete)
  // Both ends of a text cut back to the first and last thing a reader can see, with one direction mark kept at an
  // end that had one. Every step is read through once: the front by one anchored match, the end by walking back
  // over the run itself, code point by code point (several of these characters are a surrogate pair).
  const trimEnds = s => {
    let lead = '';
    const front = UNSEEN_FRONT.exec(s);
    if (front) {
      const at = firstMark(front[0]);
      if (at >= 0) lead = front[0][at]; // the first strong character of the credit, which sets its direction
      s = s.slice(front[0].length);
    }
    let end = s.length, tail = '';
    while (end > 0) {
      let from = end - 1;
      const low = s.charCodeAt(from);
      if (low >= 0xdc00 && low <= 0xdfff && from > 0) {
        const high = s.charCodeAt(from - 1);
        if (high >= 0xd800 && high <= 0xdbff) from -= 1; // one character written as two code units
      }
      const ch = s.slice(from, end);
      if (!UNSEEN.test(ch)) break;
      if (MARKS.includes(ch)) tail = ch; // walking backwards, the last one seen is the first of the run: the one the neutrals before it are weighed against
      end = from;
    }
    if (!end) return ''; // nothing a reader would see: not even the marks are a credit
    return lead + (end === s.length ? s : s.slice(0, end)) + tail;
  };
  const cleanCredit = s => trimEnds(String(s == null ? '' : s).replace(SPACES, ' ').replace(INVISIBLE, '').replace(SPACES, ' '));
  const plainCredit = s => {
    s = cleanCredit(s);
    if (!s) return ''; // nothing a reader would see is no credit: what comes next is still there to use
    return '<bdi>' + esc(cut(s, SHOWN)) + '</bdi>';
  };
  function creditOf(ds) {
    const d = ds.def;
    // A service of the user's own: what it declares about itself, else the name it was added under, else at least
    // the host it comes from (a project file can carry a service with no name at all). Each is cleaned before it is
    // taken: a declaration of nothing but invisible characters is no credit, and the name is still there to use.
    // (a name of 0 or false, which a project file can hold, is no name: the host is used, as it was before any of
    // this looked at the name at all)
    if (d.custom) return plainCredit(ds.meta && ds.meta.copyright) || plainCredit(d.name || '') || plainCredit(urlHost(d.url));
    if (d.group === 'Boundaries') return CREDIT.esri;
    return d.source === 'faa' ? CREDIT.faa : '';
  }
  // The credit a dataset has on the map now ('' for none). Add and remove stay balanced however often this is
  // called, so a text that is already up is left alone and a renamed service exchanges one text for the other.
  function setCredit(ds, text) {
    const ctl = MB.map && MB.map.attributionControl;
    text = text || '';
    if (!ctl || (ds.credit || '') === text) return;
    if (ds.credit) ctl.removeAttribution(ds.credit);
    if (text) ctl.addAttribution(text);
    ds.credit = text;
  }

  /* ---------- core ---------- */
  MB.data = {
    sets: {},          // id -> runtime state
    settings: { checkHours: 6, maxAgeDays: 7, opacity: 1 },
    lastError: null,

    init() {
      const mpane = MB.map.createPane('mb-data-markers'); // icon markers above the data canvas, below user objects
      mpane.style.zIndex = 360;
      const pane = MB.map.createPane('mb-data');
      pane.style.zIndex = 350;
      pane.style.pointerEvents = 'auto';
      const s = (MB.settings && MB.settings.data) || {};
      Object.assign(this.settings, s);
      this.applyOpacity();
      this.buildSets();
      MB.map.on('moveend zoomend', () => this.refreshSoon());
      MB.on('providers', () => { this.buildSets(); this.refreshSoon(); });
      setInterval(() => this.checkAll(), 15 * 60 * 1000); // periodic update check (honours checkHours)
      setTimeout(() => this.sweepLegacy().then(n => { if (n) MB.emit('data'); }).catch(() => {}), 20000); // once start-up has settled
    },

    buildSets() {
      const custom = ((MB.settings && MB.settings.dataServices) || []).map(c => ({
        id: 'custom:' + c.id, group: 'ArcGIS layers', source: 'custom', name: c.name, url: cutQuery(String(c.url)).replace(/\/$/, ''), minZoom: +c.minZoom || 8,
        point: !!c.point, custom: true, style: () => ({ color: c.color || '#4f8cff', weight: 2, opacity: .9, fillColor: c.color || '#4f8cff', fillOpacity: .15, radius: 6 }),
        label: p => firstText(p), fields: null, legend: [[c.name, c.color || '#4f8cff']]
      }));
      const all = MB.dataCatalog.concat(custom);
      const keep = {};
      all.forEach(def => {
        const prev = this.sets[def.id];
        keep[def.id] = prev ? Object.assign(prev, { def }) : { def, enabled: false, meta: null, group: null, cells: new Map(), feats: new Map(), failed: new Set(), loading: new Set(), status: '', error: null };
      });
      Object.keys(this.sets).forEach(id => { if (!keep[id] && this.sets[id].enabled) this.disable(id); });
      this.sets = keep;
      Object.keys(this.sets).forEach(id => { if (!this.sets[id].off) this.sets[id].off = new Set(); });
      Object.keys(this.sets).forEach(id => { if (!this.sets[id].failed) this.sets[id].failed = new Set(); });
      Object.keys(this.sets).forEach(id => { const ds = this.sets[id]; if (ds.enabled) setCredit(ds, creditOf(ds)); }); // a service renamed while it is on
      MB.emit('data');
    },

    // Persisted entry for a dataset: { on: true, off: ['E', ...] } (older projects stored `true`).
    stateFor(id) {
      MB.state.dataLayers = MB.state.dataLayers || {};
      let e = MB.state.dataLayers[id];
      if (e === true || !e || typeof e !== 'object') e = { on: !!e, off: [] };
      // Class E was one subset, 'E', before it was split by floor (ESFC, E700, E1200): hiding it hid every floor.
      if (id === 'classAirspace' && Array.isArray(e.off) && e.off.includes('E')) {
        e.off = Array.from(new Set(e.off.filter(k => k !== 'E').concat(['ESFC', 'E700', 'E1200'])));
      }
      MB.state.dataLayers[id] = e;
      return e;
    },

    subsetKey(ds, p) {
      const sub = ds.def.subsets;
      if (!sub) return null;
      const k = sub.key(p || {});
      return sub.items.some(i => i[0] === k) ? k : '__other';
    },

    isSubsetOn(ds, key) { return !ds.off.has(key); },

    setSubset(id, key, on) {
      const ds = this.sets[id];
      if (!ds) return;
      if (on) ds.off.delete(key); else ds.off.add(key);
      const st = this.stateFor(id);
      st.off = Array.from(ds.off);
      applyFilter(ds);
      MB.emit('data');
      MB.autosave();
    },

    catalog() { return Object.keys(this.sets).map(id => this.sets[id]); },

    async enable(id) {
      const ds = this.sets[id];
      if (!ds || ds.enabled) return;
      ds.enabled = true;
      if (!ds.group) ds.group = MB.kit.featureGroup([]);
      ds.group.addTo(MB.map);
      const st = this.stateFor(id);
      st.on = true;
      ds.off = new Set(st.off || []);
      applyFilter(ds);
      ds.status = 'Checking for updates…';
      MB.emit('data');
      MB.autosave();
      if (ds.def.onEnable) { try { ds.def.onEnable(ds); } catch (e) { /* ignore */ } }
      setCredit(ds, creditOf(ds)); // a custom service: its name for now, the text it declares once the metadata is in
      await this.checkUpdates(ds, false);
      this.refresh();
    },

    disable(id) {
      const ds = this.sets[id];
      if (ds && this.picked && this.picked.ds === ds) this.pick(null);
      if (!ds || !ds.enabled) return;
      ds.enabled = false;
      setCredit(ds, '');
      if (ds.group) { MB.map.removeLayer(ds.group); ds.group.clearLayers(); }
      ds.bordersDirty = true; // its border lines were cleared with the rest
      ds.cells.forEach(c => { c.shown = false; });
      ds.feats.forEach(e => { e.refs = 0; });
      if (MB.state.dataLayers) { const st = this.stateFor(id); st.on = false; }
      ds.status = '';
      MB.emit('data');
      MB.autosave();
    },

    toggle(id) { const ds = this.sets[id]; if (ds) (ds.enabled ? this.disable(id) : this.enable(id)); },

    // Re-enable the datasets recorded in the project.
    applyState() {
      const want = (MB.state.dataLayers) || {};
      Object.keys(this.sets).forEach(id => {
        const e = want[id] === undefined ? undefined : this.stateFor(id);
        const on = e === undefined ? !!this.sets[id].def.defaultOn : (e === true || (e && e.on));
        if (on && !this.sets[id].enabled) this.enable(id);
        else if (!on && this.sets[id].enabled) this.disable(id);
        else if (on) { const ds = this.sets[id]; ds.off = new Set((e && e.off) || []); applyFilter(ds); }
      });
      MB.emit('data');
    },

    // How see-through the data layers are drawn. The map draws them itself now, so this is not the opacity of the
    // pane's element any more - an element's opacity means nothing to what the engine draws - but the map's own,
    // over whatever each object asks for (js/mapkit/draw.js).
    applyOpacity() {
      ['mb-data', 'mb-data-markers'].forEach(name => {
        if (MB.map.setPaneOpacity) MB.map.setPaneOpacity(name, this.settings.opacity);
        const pane = MB.map.getPane(name);
        if (pane) pane.style.opacity = this.settings.opacity; // (whatever is still drawn as an element of the page)
      });
    },

    saveSettings() {
      MB.settings.data = Object.assign({}, this.settings);
      MB.saveSettings();
      if (MB.autosave) MB.autosave(); // the project records the data opacity
    },

    /* ----- update checks ----- */
    async loadMeta(ds) {
      if (ds.meta) return ds.meta;
      ds.meta = (await DB.get('meta', ds.def.id)) || { lastEdit: null, checkedAt: 0 };
      return ds.meta;
    },

    async checkUpdates(ds, force) {
      ds.checking = true;
      // The credit follows what the metadata says about the service; a layer switched off while the fetch was in
      // flight gets nothing back.
      try { return await this._checkUpdates(ds, force); } finally { ds.checking = false; if (ds.enabled) setCredit(ds, creditOf(ds)); }
    },

    async _checkUpdates(ds, force) {
      const meta = await this.loadMeta(ds);
      const interval = this.settings.checkHours * 3600 * 1000;
      // A custom service whose stored metadata predates the credit (no copyright field at all) is read once more
      // for it, so its credit is the service's own text and not only the name it was added under.
      const needCredit = !!ds.def.custom && !('copyright' in meta);
      if (!force && !needCredit && meta.checkedAt && Date.now() - meta.checkedAt < interval && meta.lastEdit) { ds.status = ''; return false; }
      try {
        const info = await fetch(ds.def.url + '?f=json').then(r => r.json());
        const lastEdit = (info.editingInfo && (info.editingInfo.dataLastEditDate || info.editingInfo.lastEditDate)) || null;
        ds.layerName = info.name;
        let changed = false;
        if (meta.lastEdit && lastEdit && lastEdit !== meta.lastEdit) {
          changed = true;
          await this.purge(ds);
          ds.status = 'Service data changed: reloading';
        }
        // copyrightText: what the service declares as its credit (the ArcGIS layer resource's own field; often empty)
        ds.meta = { lastEdit: lastEdit || meta.lastEdit || Date.now(), checkedAt: Date.now(), serviceName: info.name,
          // cleaned before it is cut, so what is kept is 300 characters of the credit itself and not of characters
          // that are dropped on the way to the map (see plainCredit)
          copyright: typeof info.copyrightText === 'string' ? cut(cleanCredit(info.copyrightText), 300) : '' };
        await DB.set('meta', ds.def.id, ds.meta);
        if (!changed) ds.status = '';
        ds.error = null;
        MB.emit('data');
        return changed;
      } catch (e) {
        ds.error = 'Could not reach the service (' + e.message + '); using cached data if available.';
        ds.meta = meta.lastEdit ? meta : { lastEdit: 'offline', checkedAt: 0 };
        MB.emit('data');
        return false;
      }
    },

    async checkAll(force) {
      for (const ds of this.catalog()) if (ds.enabled) await this.checkUpdates(ds, force);
      this.refresh();
    },

    async purge(ds) {
      forget(ds);
      const keys = await DB.keys('cells') || [];
      for (const k of keys) if (String(k).startsWith(ds.def.id + '|')) await DB.del('cells', k);
    },

    async clearCache() {
      for (const ds of this.catalog()) { forget(ds); ds.meta = null; }
      await DB.clear('cells'); await DB.clear('meta');
      if (MB.freqs) { MB.freqs.index = null; MB.freqs.meta = null; }
      MB.emit('data');
      await this.checkAll(true); // re-read each service's update stamp before caching anything again
    },

    async cacheStats() {
      const keys = await DB.keys('cells') || [];
      const per = {};
      keys.forEach(k => { const id = String(k).split('|')[0]; per[id] = (per[id] || 0) + 1; });
      let bytes = null;
      try { if (navigator.storage && navigator.storage.estimate) bytes = (await navigator.storage.estimate()).usage; } catch (e) { /* ignore */ }
      return { cells: keys.length, per, bytes };
    },

    /* ----- loading ----- */
    refreshSoon: null,

    // Which loading level applies at this zoom: whole dataset (optionally generalized) or bbox cells of a given size.
    levelFor(def, zoom) {
      if (def.levels && def.levels.length) {
        const i = def.levels.findIndex(l => l.maxZoom == null || zoom <= l.maxZoom);
        const idx = i < 0 ? def.levels.length - 1 : i;
        const l = def.levels[idx];
        return { idx, whole: !!l.whole, cellSize: l.cellSize || CELL, offset: l.offset || 0 };
      }
      return { idx: 0, whole: false, cellSize: def.cellSize || CELL, offset: 0 };
    },

    refresh() {
      const zoom = MB.chosenZoom();
      this.catalog().forEach(ds => {
        if (!ds.enabled || ds.checking) return; // wait until the update stamp is known before caching anything
        const from = this.minZoomOf(ds.def);
        if (zoom < from || zoom > (ds.def.maxZoom == null ? Infinity : ds.def.maxZoom)) {
          ds.status = zoom < from ? 'Zoom in to zoom ' + from + ' or closer to load' : 'Shown up to zoom ' + ds.def.maxZoom;
          ds.cells.forEach(c => hideCell(ds, c));
          return;
        }
        const level = this.levelFor(ds.def, zoom);
        const max = ds.def.maxCells || MAX_CELLS;
        const cells = level.whole ? [{ key: 'all', bounds: MB.kit.latLngBounds([-90, -180], [90, 180]) }] : cellsInView(level.cellSize, max);
        if (!cells) { ds.status = 'View too large: zoom in'; return; }
        ds.farCut = !!cells.farCut;
        const prefix = 'L' + level.idx + ':';
        cells.forEach(cell => {
          const c = ds.cells.get(prefix + cell.key);
          if (c) c.used = Date.now();
          else this.loadCell(ds, cell, level);
        });
        this.settle(ds);
        // LRU eviction of hidden cells
        if (ds.cells.size > MAX_CACHED_LAYERS) {
          const hidden = Array.from(ds.cells.entries()).filter(([, c]) => !c.shown).sort((a, b) => a[1].used - b[1].used);
          hidden.slice(0, ds.cells.size - MAX_CACHED_LAYERS).forEach(([k, c]) => { dropCell(ds, c); ds.cells.delete(k); });
        }
        if (!ds.loading.size && !ds.error) ds.status = level.whole && level.offset ? 'overview (generalized): zoom in for full detail' : '';
      });
      MB.emit('data');
    },

    // Decide which loaded cells are on the map for the current view. One detail level is shown at a time: while
    // cells of another level are still up (a zoom threshold was just crossed), this level's cells wait and the two
    // are exchanged in one step, so the layer is neither blank nor drawn (and identified) twice in between.
    settle(ds) {
      if (!ds.enabled || !ds.group) return;
      const zoom = MB.chosenZoom(), view = MB.map.viewBounds();
      if (zoom < this.minZoomOf(ds.def) || zoom > (ds.def.maxZoom == null ? Infinity : ds.def.maxZoom)) { ds.cells.forEach(c => hideCell(ds, c)); return; }
      const level = this.levelFor(ds.def, zoom), prefix = 'L' + level.idx + ':';
      const max = ds.def.maxCells || MAX_CELLS;
      const cells = level.whole ? [{ key: 'all' }] : cellsInView(level.cellSize, max);
      if (!cells) return; // view too large for this dataset: leave what is shown
      const need = cells.map(c => prefix + c.key), needed = new Set(need);
      // out of view: this level's cells at once, another level's as soon as they no longer touch the view
      ds.cells.forEach((c, key) => { if (c.shown && !needed.has(key) && (key.startsWith(prefix) || !view.intersects(c.bounds))) hideCell(ds, c); });
      const other = [];
      ds.cells.forEach((c, key) => { if (c.shown && !key.startsWith(prefix)) other.push(c); });
      // a cell that failed counts as settled: it must not hold the exchange up (it is asked for again on the next move)
      const settled = need.every(k => ds.cells.has(k) || ds.failed.has(k));
      if (other.length && !settled) return;
      other.forEach(c => hideCell(ds, c));
      need.forEach(k => { const c = ds.cells.get(k); if (c) showCell(ds, c); });
      // an error is about the view on screen: once everything it needs is loaded and current, a failure elsewhere is history
      if (need.every(k => ds.cells.has(k) && !ds.cells.get(k).stale)) ds.error = null;
    },

    async loadCell(ds, cell, level) {
      level = level || this.levelFor(ds.def, MB.chosenZoom());
      const memKey = 'L' + level.idx + ':' + cell.key;
      const key = ds.def.id + '|r' + CACHE_REV + '|' + memKey;
      if (ds.loading.has(key)) return;
      ds.loading.add(key);
      ds.failed.delete(memKey);
      ds.status = 'Loading…';
      MB.emit('data');
      const meta = await this.loadMeta(ds);
      const maxAge = this.settings.maxAgeDays * 86400 * 1000;
      let geojson = null, fromCache = false, stale = false;
      try {
        const cached = await DB.get('cells', key);
        // A cell is used only with the same service data and the same fields as the cells fetched now: a cached cell
        // with other attributes would register the polygons it shares with its neighbours a second time.
        if (cached && cached.lastEdit === meta.lastEdit && (cached.rev || 0) === (ds.def.rev || 0) && Date.now() - cached.ts < maxAge) { geojson = cached.geojson; fromCache = true; }
        if (!geojson) {
          try {
            geojson = await queryCell(ds.def.url, cell, ds.def.fields && ds.def.fields.concat(ds.def.queryFields || []), level);
            await DB.set('cells', key, { ts: Date.now(), lastEdit: meta.lastEdit, rev: ds.def.rev || 0, geojson });
          } catch (e) {
            // Offline or the service failed: anything stored for this area will do, including what an earlier
            // version saved with an offline area.
            // Only a cell like the ones fetched now (same fields, same service data): any other would sit next to
            // current cells with other attributes, its shared features registered and listed twice. Cells stored by
            // earlier versions have the fields of revision 0.
            const rev = ds.def.rev || 0;
            const old = cached ? ((cached.rev || 0) === rev && (cached.lastEdit === meta.lastEdit || meta.lastEdit === 'offline') ? cached : null)
              : (rev ? null : await legacyCell(ds, cell, memKey, level));
            if (old && old.geojson) { geojson = old.geojson; fromCache = stale = true; ds.error = 'Offline or service error: showing cached data.'; }
            else { ds.error = 'Load failed: ' + e.message; }
          }
        }
      } finally { ds.loading.delete(key); }
      if (geojson) {
        const prev = ds.cells.get(memKey);
        if (prev) dropCell(ds, prev); // loaded again (offline pre-loading, a retry): replace, never stack
        ds.cells.set(memKey, { keys: registerCell(ds, geojson, level), bounds: cell.bounds, shown: false, used: Date.now(), fromCache, stale, n: (geojson.features || []).length });
      } else ds.failed.add(memKey);
      this.settle(ds);
      if (!ds.loading.size) ds.status = ds.error ? '' : '';
      MB.emit('data');
    },

    // Cells stored by earlier versions (keys without a revision) are full detail and several megabytes each. They
    // only still serve as the fallback for an offline area saved with its data; without one, remove them.
    async sweepLegacy() {
      if (MB.offline && (MB.offline.areas || []).some(a => a.dataCells)) return 0;
      const keys = (await DB.keys('cells') || []).filter(k => /^[^|]+\|L\d+:/.test(String(k)));
      for (const k of keys) await DB.del('cells', k);
      return keys.length;
    },

    // How much of a layer is shown, and that the farthest ground of a steeply tilted view is without it.
    shownText(ds, count) { return count + (ds.farCut ? ' (not at the far edge: zoom in or tilt less)' : ''); },

    featureCount(ds) { let n = 0; if (ds.group) ds.feats.forEach(e => { if (e.refs > 0 && (ds.def.borders || ds.group.hasLayer(e.layer))) n++; }); return n; }
  };
  MB.data.refreshSoon = MB.debounce(() => MB.data.refresh(), 350);
  MB.data.cellsFor = cellsFor;
  MB.data.cellsInView = cellsInView;
  MB.data.db = DB;

  // Re-style every loaded feature of a dataset (used when derived info such as frequencies arrives later).
  MB.data.restyle = function (id) {
    const ds = MB.data.sets[id];
    if (!ds || !ds.def.style) return;
    ds.feats.forEach(e => {
      const l = e.layer;
      if (l.setIcon && ds.def.icon && l.feature) l.setIcon(makeIcon(ds.def, l.feature.properties));
      else if (l.setStyle && l.feature) l.setStyle(ds.def.style(l.feature.properties || {}));
    });
  };

  // Whether two convex outlines (points, in order) share any ground: they do unless a side of one has the whole of
  // the other beyond it.
  function overlap(a, b) {
    const apart = (p, q) => p.some((u, i) => {
      const v = p[(i + 1) % p.length], nx = v.y - u.y, ny = u.x - v.x;
      const of = r => r.map(t => t.x * nx + t.y * ny), P = of(p), Q = of(q);
      return Math.max(...P) <= Math.min(...Q) || Math.max(...Q) <= Math.min(...P);
    });
    return !apart(a, b) && !apart(b, a);
  }

  // The cells this view needs, or null when it is too large for the dataset: more than `max` of them.
  // North-up and flat that is every cell of the view's box. Turned or tilted the screen is only part of the box
  // around it, and only the cells on the screen are asked for. Whether the view is too large is asked of the same
  // place and zoom flat and north-up, so turning or tilting the map never takes a layer away; what the turn adds is
  // loaded whole, and what a steep tilt adds beyond twice the limit is left out from the far edge down.
  function cellsInView(size, max) {
    const map = MB.map, within = cells => (cells.length > max ? null : cells);
    if (!map.getBearing() && !map.getPitch()) return within(cellsFor(map.viewBounds(), size, max));
    if (!within(cellsFor(map.flatBounds(), size, max))) return null;
    // on the plane of the ground, where the screen is a trapezoid with its near edge down (js/mapkit/map.js, toPlane)
    const screen = map.viewCorners().map(ll => map.toPlane(ll));
    const seen = cellsFor(map.viewBounds(), size, Infinity).map(cell => {
      const b = cell.bounds, pts = [b.getSouthWest(), b.getSouthEast(), b.getNorthEast(), b.getNorthWest()].map(ll => map.toPlane(ll));
      return overlap(screen, pts) ? { cell, near: Math.max(...pts.map(p => p.y)) } : null;
    }).filter(Boolean);
    const asked = seen.sort((a, b) => b.near - a.near).slice(0, 2 * max).map(c => c.cell);
    asked.farCut = seen.length > asked.length; // (said beside the layer: MB.data.shownText)
    return asked;
  }

  function cellsFor(bounds, size, max) {
    size = size || CELL; max = max || MAX_CELLS;
    const out = [];
    const s = Math.max(-90, Math.floor(bounds.getSouth() / size) * size), n = Math.min(90, bounds.getNorth());
    const w = Math.max(-180, Math.floor(bounds.getWest() / size) * size), e = Math.min(180, bounds.getEast());
    for (let lat = s; lat < n; lat += size) {
      for (let lng = w; lng < e; lng += size) {
        const la = +lat.toFixed(2), lo = +lng.toFixed(2);
        out.push({ key: la + '_' + lo, bounds: MB.kit.latLngBounds([la, lo], [la + size, lo + size]) });
        if (out.length > max + 1) return out;
      }
    }
    return out;
  }

  /* ----- request scheduling -----
   * The FAA services meter all of their users against one quota (x-esri-org-request-units-per-min). When it is
   * used up a query answers "429 ... Retry after N sec", often inside an HTTP 200. Queries therefore run a few at
   * a time, and a 429 pauses every query to that host until the stated time; they are then tried again instead
   * of leaving a hole in the map. */
  const net = { active: 0, queue: [], pausedUntil: {}, timer: null };
  const hostOf = url => { try { return new URL(url).host; } catch (e) { return ''; } };

  function throttled(host, task) {
    return new Promise((resolve, reject) => { net.queue.push({ host, task, resolve, reject, tries: 0 }); pump(); });
  }
  function pump() {
    while (net.active < MAX_ACTIVE && net.queue.length) {
      const now = Date.now();
      const i = net.queue.findIndex(j => !(net.pausedUntil[j.host] > now));
      if (i < 0) { // everything waiting is paused: wake when the first pause ends
        const wake = Math.min.apply(null, net.queue.map(j => net.pausedUntil[j.host]));
        clearTimeout(net.timer);
        net.timer = setTimeout(pump, Math.max(50, wake - now));
        return;
      }
      const job = net.queue.splice(i, 1)[0];
      net.active++;
      job.task().then(job.resolve, err => {
        if (err && err.retryAfter && job.tries < 3) {
          job.tries++;
          net.pausedUntil[job.host] = Date.now() + err.retryAfter * 1000;
          net.queue.unshift(job);
          MB.emit('data'); // the panel says what is being waited for
        } else job.reject(err);
      }).finally(() => { net.active--; pump(); });
    }
  }
  // Seconds until queries to this dataset's service resume, or 0.
  MB.data.pausedFor = ds => Math.max(0, Math.ceil(((net.pausedUntil[hostOf(ds.def.url)] || 0) - Date.now()) / 1000));

  async function fetchJson(u) {
    const r = await fetch(u);
    let j = null;
    try { j = await r.json(); } catch (e) { /* not JSON */ }
    const err = j && j.error;
    if (r.status === 429 || (err && +err.code === 429)) {
      const text = err ? [err.message].concat(err.details || []).join(' ') : '';
      const m = /retry after (\d+)/i.exec(text);
      const e = new Error('the service is over its request quota');
      e.retryAfter = Math.min(120, +(m ? m[1] : (r.headers.get('Retry-After') || 60)) || 60) + Math.random() * 3; // jitter: do not all return at once
      throw e;
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (!j) throw new Error('unreadable response');
    if (err) throw new Error(err.message || 'service error');
    return j;
  }

  // Decimal places worth sending for a given generalization tolerance (degrees): one digit finer than the tolerance.
  function precisionFor(offset) {
    if (!offset) return '6';
    return offset >= 0.01 ? '3' : (offset >= 0.001 ? '4' : (offset >= 0.0001 ? '5' : '6'));
  }

  async function queryCell(url, cell, fields, level) {
    const b = cell.bounds;
    const features = [];
    let offset = 0;
    for (let page = 0; page < 30; page++) {
      const p = new URLSearchParams({
        where: '1=1', outFields: fields ? fields.join(',') : '*', outSR: '4326', geometryPrecision: precisionFor(level && level.offset), f: 'geojson',
        resultOffset: String(offset), resultRecordCount: '2000'
      });
      if (!(level && level.whole)) {
        p.set('geometry', [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','));
        p.set('geometryType', 'esriGeometryEnvelope'); p.set('inSR', '4326'); p.set('spatialRel', 'esriSpatialRelIntersects');
      }
      if (level && level.offset) p.set('maxAllowableOffset', String(level.offset));
      const j = await throttled(hostOf(url), () => fetchJson(url + '/query?' + p.toString()));
      const feats = j.features || [];
      features.push(...feats);
      const more = (j.properties && j.properties.exceededTransferLimit) || j.exceededTransferLimit;
      if (!more || !feats.length) break;
      offset += feats.length;
    }
    return { type: 'FeatureCollection', features };
  }

  function firstText(p) {
    for (const k of ['NAME', 'name', 'title', 'Name', 'SITE_NAME', 'Facility', 'IDENT']) if (p[k]) return String(p[k]);
    const k = Object.keys(p).find(x => typeof p[x] === 'string' && p[x]);
    return k ? p[k] : '';
  }

  function fmtVal(k, v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number' && v > 1e11 && /date|time|eff|edit|start|end/i.test(k)) return new Date(v).toLocaleString();
    return String(v);
  }

  function popupHtml(ds, p) {
    if (ds.def.popupRows) { // an imported layer: the fields its settings show, under their display names
      let rows = '';
      // (a value with formatting: kept, made safe)
      try { rows = ds.def.popupRows(p).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${MB.richValue(v)}</td></tr>`).join(''); } catch (e) { /* ignore */ }
      return `<div class="mb-popup"><div class="mb-popup-title">${esc(ds.def.name)}</div><table class="mb-datatable">${rows}</table></div>`;
    }
    const keys = ds.def.fields || Object.keys(p).filter(k => !/^(OBJECTID|GLOBAL_?ID|Shape__|GlobalID)/i.test(k)).slice(0, 18);
    const row = (k, v) => v ? `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>` : '';
    let rows = keys.map(k => row(k, fmtVal(k, p[k]))).join('');
    if (ds.def.rows) { try { rows += ds.def.rows(p).map(([k, v]) => row(k, v)).join(''); } catch (e) { /* ignore */ } }
    return `<div class="mb-popup"><div class="mb-popup-title">${esc(ds.def.name)}</div><table class="mb-datatable">${rows}</table></div>`;
  }

  // What an earlier version stored for this area: keys without a revision, kept only for an offline area saved
  // with its data. Boundary and custom layers used the cells they use now; FAA data was a single full-detail level
  // of 0.5 degree cells ("L0"), so a larger cell is put together from the old ones inside it.
  async function legacyCell(ds, cell, memKey, level) {
    const features = [];
    let found = false;
    const take = rec => { if (rec && rec.geojson && Array.isArray(rec.geojson.features)) { found = true; for (const f of rec.geojson.features) features.push(f); } };
    take(await DB.get('cells', ds.def.id + '|' + memKey));
    if (!level.whole && level.cellSize <= 2) {
      for (const sub of cellsFor(cell.bounds, CELL)) take(await DB.get('cells', ds.def.id + '|L0:' + sub.key));
    }
    return found ? { geojson: { type: 'FeatureCollection', features } } : null; // a feature in several of them is registered once
  }

  /* ----- feature registry -----
   * A polygon that spans several cells comes back from each of their queries. Features therefore live once per
   * dataset in ds.feats (key -> { layer, cells, refs }): `cells` counts the loaded cells that contain the feature,
   * `refs` the shown ones. It is on the map while refs > 0 and its sub-element toggle is on, so it is built,
   * projected, drawn and identified exactly once however many cells it touches. */

  // Identity across cells: the attributes plus a cheap fingerprint of the geometry (the same feature at another
  // detail level has other vertices and is a different entry).
  function featureKey(f) {
    const g = f.geometry || {};
    let n = 0, sx = 0, sy = 0;
    const walk = a => {
      if (typeof a[0] === 'number') { n++; sx += a[0] * (n % 7 + 1); sy += a[1] * (n % 5 + 1); }
      else for (let i = 0; i < a.length; i++) walk(a[i]);
    };
    if (Array.isArray(g.coordinates)) walk(g.coordinates);
    return JSON.stringify(f.properties || {}) + '|' + g.type + '|' + n + '|' + sx.toFixed(4) + '|' + sy.toFixed(4);
  }

  // Build layers for the features of a cell that are not known yet; returns the keys of every feature in the cell.
  function registerCell(ds, geojson, level) {
    const keys = new Set(), fresh = [], keyOf = new Map();
    (geojson.features || []).forEach(f => {
      if (!f || !f.geometry) return;
      const k = featureKey(f);
      if (keys.has(k)) return;
      keys.add(k);
      const e = ds.feats.get(k);
      if (e) e.cells++; else { fresh.push(f); keyOf.set(f, k); }
    });
    if (fresh.length) {
      const built = buildGeoJson(ds, { type: 'FeatureCollection', features: fresh });
      const layers = built.getLayers();
      // Detach them from the group they were built in: a group holds all of its layers and each layer holds its
      // group back (its event parent), so one surviving feature would keep its evicted siblings in memory.
      built.clearLayers();
      layers.forEach(l => {
        const k = keyOf.get(l.feature);
        if (k) ds.feats.set(k, { layer: l, cells: 1, refs: 0, level: level ? level.idx : 0, offset: level ? level.offset : 0 });
      });
      if (ds.def.borders) ds.bordersDirty = true;
    }
    return Array.from(keys).filter(k => ds.feats.has(k)); // a geometry that could not be built has no entry
  }

  function sync(ds, e) {
    if (!ds.group) return;
    if (ds.def.borders) { scheduleBorders(ds); return; } // drawn as shared edges, not as the polygons themselves
    const on = ds.group.hasLayer(e.layer);
    const want = e.refs > 0 && !(ds.def.subsets && ds.off.has(MB.data.subsetKey(ds, e.layer.feature && e.layer.feature.properties)));
    const bands = e.layer._mbBands;
    // The band symbol goes on before the area it belongs to, so the area's own outline is drawn over it, and off
    // with it, so nothing of an area that is no longer shown is left behind.
    if (want && !on) { if (bands) bands.forEach(b => ds.group.addLayer(b)); ds.group.addLayer(e.layer); }
    else if (!want && on) { ds.group.removeLayer(e.layer); if (bands) bands.forEach(b => ds.group.removeLayer(b)); }
  }
  function showCell(ds, c) {
    if (c.shown) return;
    c.shown = true;
    c.keys.forEach(k => { const e = ds.feats.get(k); if (e) { e.refs++; sync(ds, e); } });
  }
  function hideCell(ds, c) {
    if (!c.shown) return;
    c.shown = false;
    c.keys.forEach(k => { const e = ds.feats.get(k); if (e) { e.refs--; sync(ds, e); } });
  }
  // Forget a cell: its features go too once no other loaded cell contains them.
  function dropCell(ds, c) {
    hideCell(ds, c);
    c.keys.forEach(k => { const e = ds.feats.get(k); if (e && --e.cells <= 0) { ds.feats.delete(k); ds.bordersDirty = true; } });
  }
  function forget(ds) {
    if (ds.group) ds.group.clearLayers();
    ds.borderLines = null; ds.bordersShown = null; ds.bordersDirty = true;
    ds.cells.clear();
    ds.feats.clear();
    ds.failed.clear();
  }
  // Apply the dataset's sub-element toggles to what is on the map.
  function applyFilter(ds) { ds.feats.forEach(e => sync(ds, e)); }

  /* ----- land borders: the edges two neighbouring polygons share -----
   * For a dataset with `borders` (a function naming a feature's side: its country, its state), the polygons are
   * not drawn. Each edge of a polygon that lies along another polygon of a different side becomes part of a border
   * line between the two; edges along nothing (coastlines) are dropped. Neighbours simplified separately do not
   * share vertices any more, so "along" is judged within a tolerance of a few times the simplification. Each border
   * is drawn once for its pair, and hovering it names both sides. */
  function scheduleBorders(ds) {
    if (ds.bordersTimer) return;
    ds.bordersTimer = setTimeout(() => { ds.bordersTimer = null; updateBorders(ds); }, 30);
  }

  function polygonsOf(g) {
    if (!g) return [];
    if (g.type === 'Polygon') return [g.coordinates];
    if (g.type === 'MultiPolygon') return g.coordinates;
    return [];
  }

  // Shared edges of the shown features of one detail level, as polylines per pair of sides.
  function buildBorders(ds, entries, offset) {
    const def = ds.def;
    const eps = Math.max(2.5 * offset, 2e-5);                // degrees
    const G = Math.max(eps * 2, 0.02);                       // index cell, degrees
    const items = entries.map((e, i) => {
      const p = (e.layer.feature && e.layer.feature.properties) || {};
      // rings smaller than the shortest border stretch (1.5 tolerances) are dropped: sub-pixel at the zooms that tolerance serves (most of a
      // simplified world dataset is such islets), and too small to hold a border
      const big = ring => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const c of ring) { if (c[0] < x0) x0 = c[0]; if (c[0] > x1) x1 = c[0]; if (c[1] < y0) y0 = c[1]; if (c[1] > y1) y1 = c[1]; } return Math.hypot(x1 - x0, y1 - y0) >= 1.5 * eps; }; // the shortest stretch matching accepts
      return { i, side: def.borders(p), label: def.label ? String(def.label(p)) : '', rings: polygonsOf(e.layer.feature && e.layer.feature.geometry).flat().filter(big) };
    });
    // The grid cells an edge passes through, widened by eps (numeric keys). A short edge takes the cells of its
    // widened box; a long one is sampled along its length, so it is in every cell along it (not in its whole bounding
    // box) and the index stays proportional to the outlines' length.
    const key = (gx, gy) => (gx + 4096) * 8192 + (gy + 4096);
    const cellsAlong = (a, b) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), keys = new Set();
      const box = (xa, ya, xb, yb) => {
        const x0 = Math.floor((Math.min(xa, xb) - eps) / G), x1 = Math.floor((Math.max(xa, xb) + eps) / G);
        const y0 = Math.floor((Math.min(ya, yb) - eps) / G), y1 = Math.floor((Math.max(ya, yb) + eps) / G);
        for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) keys.add(key(gx, gy));
      };
      if (len <= G) box(a[0], a[1], b[0], b[1]);
      else {
        const n = Math.ceil(len / G);
        for (let k = 0; k < n; k++) box(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, a[0] + (b[0] - a[0]) * (k + 1) / n, a[1] + (b[1] - a[1]) * (k + 1) / n);
      }
      return Array.from(keys);
    };
    const grid = new Map();
    items.forEach(it => { it.edges = it.rings.map(ring => {
      const edges = [];
      for (let s = 1; s < ring.length; s++) {
        const v = { it, a: ring[s - 1], b: ring[s], keys: cellsAlong(ring[s - 1], ring[s]) }; // its cells, kept for the lookup below
        v.keys.forEach(k => { let arr = grid.get(k); if (!arr) grid.set(k, arr = []); arr.push(v); });
        edges.push(v);
      }
      return edges;
    }); });
    // Which stretch of edge AB runs along edge CD: the part of CD within eps of the line through AB, projected onto
    // AB (as parameters 0..1), or null. The two must run roughly the same way (within 25 degrees: a shared border
    // simplified on each side separately stays close to parallel), so edges that cross are never a border, however
    // shallow the crossing; and the stretch must be at least 1.5 eps long.
    const MAX_SIN = Math.sin(25 * Math.PI / 180);
    const alongStretch = (A, B, C, D) => {
      const ux = B[0] - A[0], uy = B[1] - A[1], L = Math.hypot(ux, uy);
      if (!L) return null;
      const vx = D[0] - C[0], vy = D[1] - C[1], M = Math.hypot(vx, vy);
      if (!M || Math.abs(ux * vy - uy * vx) / (L * M) > MAX_SIN) return null;
      const nx = -uy / L, ny = ux / L;
      const dC = (C[0] - A[0]) * nx + (C[1] - A[1]) * ny, dD = (D[0] - A[0]) * nx + (D[1] - A[1]) * ny, dd = dD - dC;
      let s0 = 0, s1 = 1;
      if (Math.abs(dd) < 1e-15) { if (Math.abs(dC) > eps) return null; }
      else { let lo = (-eps - dC) / dd, hi = (eps - dC) / dd; if (lo > hi) [lo, hi] = [hi, lo]; s0 = Math.max(0, lo); s1 = Math.min(1, hi); if (s0 >= s1) return null; }
      const t = s => (((C[0] + (D[0] - C[0]) * s) - A[0]) * ux + ((C[1] + (D[1] - C[1]) * s) - A[1]) * uy) / (L * L);
      let t0 = t(s0), t1 = t(s1);
      if (t0 > t1) [t0, t1] = [t1, t0];
      t0 = Math.max(0, t0); t1 = Math.min(1, t1);
      return (t1 - t0) * L > 1.5 * eps ? [t0, t1] : null;
    };
    // For each edge, the stretches along each neighbour of another side (merged), in order along the edge.
    let stamp = 0;
    const stretches = (it, edge) => {
      const a = edge.a, b = edge.b, byN = new Map(), mark = ++stamp;
      const minX = Math.min(a[0], b[0]) - eps, maxX = Math.max(a[0], b[0]) + eps, minY = Math.min(a[1], b[1]) - eps, maxY = Math.max(a[1], b[1]) + eps;
      for (const k of edge.keys) {
        const arr = grid.get(k);
        if (!arr) continue;
        for (const v of arr) {
          if (v.seen === mark || v.it === it || v.it.side === it.side) continue;
          v.seen = mark;
          // cheap rejection: boxes apart by more than eps
          if (Math.max(v.a[0], v.b[0]) < minX || Math.min(v.a[0], v.b[0]) > maxX || Math.max(v.a[1], v.b[1]) < minY || Math.min(v.a[1], v.b[1]) > maxY) continue;
          const r = alongStretch(a, b, v.a, v.b);
          if (r) { let rs = byN.get(v.it); if (!rs) byN.set(v.it, rs = []); rs.push(r); }
        }
      }
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, gap = eps / L, out = [];
      byN.forEach((arr, n) => {
        arr.sort((x, y) => x[0] - y[0]);
        let cur = null;
        arr.forEach(r => { if (cur && r[0] <= cur[1] + gap) cur[1] = Math.max(cur[1], r[1]); else { if (cur) out.push({ n, t0: cur[0], t1: cur[1] }); cur = r.slice(); } });
        if (cur) out.push({ n, t0: cur[0], t1: cur[1] });
      });
      return out.sort((x, y) => x.t0 - y.t0);
    };
    // Walk each ring, joining stretches along the same neighbour into lines; a pair is drawn from one side only.
    const pairs = new Map();
    items.forEach(it => it.edges.forEach(edges => {
      let run = null, runWith = null, runOpenEnd = false;
      const flush = () => { if (run && run.length > 1) { const key = it.side + '\u0000' + runWith.side; let p = pairs.get(key); if (!p) pairs.set(key, p = { a: it, b: runWith, lines: [] }); p.lines.push(run); } run = null; runWith = null; runOpenEnd = false; };
      for (const edge of edges) {
        const a = edge.a, b = edge.b, L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, near = eps / L;
        const at = t => [a[1] + (b[1] - a[1]) * t, a[0] + (b[0] - a[0]) * t]; // [lat, lng]
        let continued = false;
        for (const st of stretches(it, edge)) {
          if (it.side > st.n.side) continue; // drawn from the other side
          if (run && runWith === st.n && runOpenEnd && st.t0 <= near) run.push(at(st.t1)); // goes on from the previous edge
          else { flush(); runWith = st.n; run = [at(st.t0), at(st.t1)]; }
          runOpenEnd = st.t1 >= 1 - near;
          continued = true;
        }
        if (!continued || !runOpenEnd) flush();
      }
      flush();
    }));
    const style = def.style({}), casing = style.casing;
    const lines = [];
    pairs.forEach(p => {
      // the casing first (drawn under the line), solid, not clickable
      if (casing) lines.push(MB.kit.polyline(p.lines, Object.assign({ fill: false, lineJoin: 'round' }, casing, { pane: 'mb-data', renderer: dataRenderer(), interactive: false })));
      const line = MB.kit.polyline(p.lines, Object.assign({}, style, { pane: 'mb-data', renderer: dataRenderer(), interactive: true }));
      const names = [p.a.label, p.b.label].filter(Boolean);
      if (names.length) line.bindTooltip(esc(names.join(' / ')), { sticky: true, className: 'mb-name-tip', direction: 'top', opacity: .95 });
      lines.push(line);
    });
    return lines;
  }

  // Put the borders of what is shown now on the map (rebuilt when the shown features change).
  function updateBorders(ds) {
    if (!ds.group) return;
    const shown = [];
    ds.feats.forEach(e => { if (e.refs > 0) shown.push(e); });
    const sig = shown.length + ':' + shown.map(e => MB.data.registryId(e)).join(',');
    if (!ds.bordersDirty && sig === ds.bordersSig) return;
    ds.bordersDirty = false;
    ds.bordersSig = sig;
    (ds.bordersShown || []).forEach(l => ds.group.removeLayer(l));
    const byLevel = new Map();
    shown.forEach(e => { let a = byLevel.get(e.level); if (!a) byLevel.set(e.level, a = []); a.push(e); });
    const t0 = performance.now();
    let lines = [];
    byLevel.forEach(entries => { lines = lines.concat(buildBorders(ds, entries, entries[0].offset || 0)); });
    ds.bordersMs = Math.round(performance.now() - t0);
    lines.forEach(l => ds.group.addLayer(l));
    ds.bordersShown = lines;
  }
  // A stable id per registry entry (for knowing when the shown set changed).
  let regIds = new WeakMap(), regNext = 0;
  MB.data.registryId = e => { let id = regIds.get(e); if (id == null) regIds.set(e, id = ++regNext); return id; };

  /* ----- the two chart band symbols -----
   * A chart draws Class E airspace with a floor above the surface as a vignette (a band fading inward from the
   * outline) and special use airspace with a comb (ticks along the inside of the outline). The engine has no style
   * for either, so each is drawn as lines of its own along the area's outline, in the area's color, and carried
   * with the area (sync below adds and removes them together). None of them takes a pointer, so a click still
   * finds the area under it, and none of them is a feature, so identify and restyle never see one.
   *
   * What is not the same as the drawing this replaces: that one clipped both symbols to the inside of the outline.
   * These straddle it, so a band reaches about half its width outside the area and a comb's ticks stick out by
   * half their length. Keeping them inside would mean offsetting each ring inward, which is a piece of geometry of
   * its own; the look at chart scale is close, and where two areas meet the band is a little wider. */
  const VIGNETTE = [[13, .1], [8, .13], [3.5, .17]];  // three widths over each other: darkest at the outline
  const COMB_WEIGHT = 7;                             // a tick 7 px long, reaching in from the outline...
  const COMB_DASH = '1.5,6.5';                       // ...1.5 px wide, every 8 px along it

  // Every ring of a shape, closed, with whether it is a hole: the first ring of each part is its outline and the
  // rest are the holes in it (which is how a shape holds its points, however deeply its parts are nested).
  function closedRings(latlngs, out, inPart) {
    out = out || [];
    if (!latlngs || !latlngs.length) return out;
    if (MB.isLatLng(latlngs[0])) {
      if (latlngs.length > 2) out.push({ ring: latlngs.concat([latlngs[0]]), hole: !!inPart });
      return out;
    }
    latlngs.forEach((part, i) => closedRings(part, out, inPart || (MB.isLatLng(part[0]) && i > 0)));
    return out;
  }

  /* Which side of a ring the area it bounds is on, as the engine measures an offset: +1 for the right of the way
   * the ring runs on screen, -1 for the left.
   *
   * The ring's own winding says it. A ring that runs counterclockwise over the ground - with north up - has the
   * ground it bounds on its left, and the screen keeps that side: an edge running east is drawn running right, and
   * what is north of it is drawn above it, which is the left of the way it runs. The engine offsets to the right,
   * so for such a ring the inside is a negative offset. A hole runs the other way round the ground it leaves out,
   * so for a hole the area of the shape is on the other side again.
   *
   * Longitudes are unwrapped as the ring is walked, so a ring drawn across the date line (where a longitude jumps
   * by 360) is measured as the ring it is and not as one wrapped the long way round the world. */
  function inwardSign(ring, hole) {
    let twice = 0, lon = ring[0].lng;
    for (let i = 0; i < ring.length - 1; i++) {
      const a = unwrap(ring[i].lng, lon), b = unwrap(ring[i + 1].lng, a);
      twice += (b - a) * (ring[i].lat + ring[i + 1].lat);
      lon = b;
    }
    // (twice is -2x the signed area with north up: a ring that runs counterclockwise there makes it negative)
    const ccw = twice < 0;
    return (ccw ? -1 : 1) * (hole ? -1 : 1);
  }
  const unwrap = (lng, from) => lng - 360 * Math.round((lng - from) / 360);

  // The same ring, begun and ended halfway along its first side instead of at a corner: where a line closes its
  // two ends meet, and a corner is the one place where that join shows.
  function seamOffCorner(ring) {
    if (ring.length < 4) return ring;
    const a = ring[0], b = ring[1];
    const mid = MB.kit.latLng((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
    return [mid].concat(ring.slice(1), [mid]);
  }

  // The lines that draw an area's band symbol, or null when its style asks for none. Each is offset inward by half
  // its own width, so the whole of it lies inside the outline and two areas that touch never run into each other.
  function bandLayers(layer) {
    const o = layer.options;
    if (!o || !o.band || !layer.getLatLngs) return null;
    const rings = closedRings(layer.getLatLngs());
    if (!rings.length) return null;
    const base = {
      // A mitered join fills the outside of a turn, which an offset line would otherwise leave open as a wedge at
      // every corner, and square ends meet flush where the ring closes instead of piling up into a blob.
      pane: 'mb-data', renderer: dataRenderer(), interactive: false,
      fill: false, lineJoin: 'miter', lineCap: 'butt', color: o.color
    };
    const widths = o.band === 'comb'
      ? [[COMB_WEIGHT, o.opacity == null ? .9 : o.opacity, { dashArray: COMB_DASH, lineCap: 'butt' }]]
      : VIGNETTE.map(([weight, opacity]) => [weight, opacity, null]);
    const out = [];
    // One line per ring, because which way is inward is the ring's own answer.
    for (const { ring, hole } of rings) {
      const inward = inwardSign(ring, hole);
      const line = seamOffCorner(ring);
      for (const [weight, opacity, extra] of widths) {
        out.push(MB.kit.polyline([line], Object.assign({}, base, extra, { weight, opacity, lineOffset: inward * weight / 2 })));
      }
    }
    return out.length ? out : null;
  }

  // What every data layer is drawn with. The map draws these itself now (js/mapkit/draw.js: one source and a handful
  // of layers for the whole dataset), so this is no longer a renderer of anything - only the tolerance is still
  // read, by the hit test, which is why it is still handed to every object.
  function dataRenderer() {
    if (!MB.data.renderer) MB.data.renderer = MB.kit.canvas({ pane: 'mb-data', padding: 0.5, tolerance: 3 });
    return MB.data.renderer;
  }
  MB.data.dataRenderer = dataRenderer;
  // The band symbols, for the tests and for whoever reads them (tests/datalayers.test.js).
  MB.data.bands = { rings: closedRings, of: bandLayers, inward: inwardSign };

  /* ----- chart-style icons for point datasets ----- */
  function airportIcon(p) {
    const priv = p.PRIVATEUSE === 'Y' || p.PRIVATEUSE === 1 || p.PRIVATEUSE === '1';
    const towered = !priv && MB.freqs && MB.freqs.index && MB.freqs.hasTower(p);
    const c = priv ? '#78909c' : (towered ? '#1f5fd6' : '#c2185b');
    const type = (p.TYPE_CODE || '').toUpperCase();
    const ring = `<circle cx="12" cy="12" r="9" fill="rgba(255,255,255,.92)" stroke="${c}" stroke-width="2.3"/>`;
    if (type === 'HP' || type === 'HELIPORT') return `<svg viewBox="0 0 24 24">${ring}<text x="12" y="16.5" text-anchor="middle" font-size="12" font-weight="700" fill="${c}" font-family="system-ui,sans-serif">H</text></svg>`;
    if (type === 'SP' || type === 'SEAPLANE') return `<svg viewBox="0 0 24 24">${ring}<path d="M12 6.5v10M8 10h8M7.5 13c0 3 2 4.5 4.5 4.5s4.5-1.5 4.5-4.5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/></svg>`;
    if (type === 'GL' || type === 'GLIDERPORT') return `<svg viewBox="0 0 24 24">${ring}<path d="M5 12h14M12 9v6" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/></svg>`;
    if (type === 'UL' || type === 'ULTRALIGHT') return `<svg viewBox="0 0 24 24">${ring}<text x="12" y="16.5" text-anchor="middle" font-size="11" font-weight="700" fill="${c}" font-family="system-ui,sans-serif">U</text></svg>`;
    // airport: ring with a runway bar; towered airports get the chart's outer tick marks
    const ticks = towered ? '<path d="M12 1v3M12 20v3M1 12h3M20 12h3" stroke="' + c + '" stroke-width="2"/>' : '';
    return `<svg viewBox="0 0 24 24">${ticks}${ring}<rect x="4.5" y="10.4" width="15" height="3.2" rx="1.2" fill="${c}" transform="rotate(-35 12 12)"/></svg>`;
  }
  function stadiumIcon() {
    return '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="10" ry="6.5" fill="rgba(255,255,255,.92)" stroke="#ef6c00" stroke-width="2.3"/><rect x="7.5" y="9.3" width="9" height="5.4" rx="1" fill="none" stroke="#ef6c00" stroke-width="1.6"/><path d="M12 9.3v5.4" stroke="#ef6c00" stroke-width="1.4"/></svg>';
  }
  function makeIcon(def, p) {
    const s = def.iconSize || 22;
    return MB.kit.divIcon({ className: 'mb-data-icon', html: def.icon(p || {}), iconSize: [s, s], iconAnchor: [s / 2, s / 2] });
  }

  function buildGeoJson(ds, geojson) {
    const def = ds.def;
    const renderer = dataRenderer();
    return MB.kit.geoJSON(geojson, {
      pane: 'mb-data', renderer,
      style: f => def.style(f.properties || {}),
      pointToLayer: (f, ll) => def.icon
        ? MB.kit.marker(ll, { icon: makeIcon(def, f.properties), pane: 'mb-data-markers', keyboard: false })
        : MB.kit.circleMarker(ll, Object.assign({ pane: 'mb-data', renderer }, def.style(f.properties || {}))),
      onEachFeature: (f, layer) => {
        const p = f.properties || {};
        layer._mbBands = bandLayers(layer); // a vignette or a comb, drawn under the area and carried with it
        const lbl = def.label ? def.label(p) : firstText(p);
        if (lbl) layer.bindTooltip(esc(String(lbl)), { sticky: true, className: 'mb-name-tip', direction: 'top', opacity: .95 });
        layer.on('click', e => {
          const t = MB.tools.current;
          if (t !== 'select' && t !== 'move' && t !== 'present') return;
          MB.kit.DomEvent.stopPropagation(e);
          MB.data.identify(e.latlng, e.containerPoint, layer);
        });
      }
    });
  }

  /* ---------- identify: everything under a click in one popup ---------- */

  // Does a click at this point concern the layer? Points within a few pixels; lines and outlines within the click
  // tolerance; for a tiled dataset, only the square the point is in (a tap near an edge is not also its neighbour).
  // The test against what is drawn is the map kit's, done against the very geometry the engine was given
  // (js/mapkit/draw.js, MB.kit.hitTest).
  function hitTest(ds, l, lp, cp) {
    try {
      if (l.getLatLng) return MB.map.latLngToContainerPoint(l.getLatLng()).distanceTo(cp) <= 14;
      if (ds.def.tiled && l instanceof MB.kit.Polygon) return MB.kit.hitTest.inside(l, lp);
      return MB.kit.hitTest.at(l, lp);
    } catch (err) { return false; }
  }

  // Features of every enabled dataset at this point (polygons containing it, lines/points within a few pixels), top-most first.
  MB.data.featuresAt = function (latlng, containerPoint) {
    const map = MB.map;
    const lp = map.latLngToLayerPoint(latlng);
    const cp = containerPoint || map.latLngToContainerPoint(latlng);
    const hits = [];
    const sets = this.catalog().filter(ds => ds.enabled && ds.def.group !== 'Boundaries').reverse(); // later datasets draw on top
    sets.forEach(ds => {
      if (!ds.group) return;
      ds.feats.forEach(e => {
        const l = e.layer;
        if (e.refs <= 0 || !l.feature || !ds.group.hasLayer(l)) return;
        if (hitTest(ds, l, lp, cp)) hits.push({ ds, layer: l, props: l.feature.properties || {} });
      });
    });
    // imported files (fileimports.js): drawn after the data, so on top
    const imported = [];
    if (MB.imports) MB.imports.sets().slice().reverse().forEach(ds => ds.group.eachLayer(l => {
      if (!l.feature) return;
      let hit = false; // a multipoint is a group of points: any of them
      if (l.eachLayer && !l.getLatLng) l.eachLayer(c => { hit = hit || hitTest(ds, c, lp, cp); }); else hit = hitTest(ds, l, lp, cp);
      if (hit) imported.push({ ds, layer: l, props: l.feature.properties || {} });
    }));
    return imported.concat(hits); // every feature is in the registry once: distinct features are never merged, duplicates never appear
  };

  // The user's own objects at this point (shown ones only), top-most first: they draw above every dataset.
  // Lines, shapes and circles by their geometry, ground images by their bounds, and markers (pins, text, pinned
  // SVGs) by what they show on screen, wherever it sits around their anchor.
  MB.data.objectsAt = function (latlng, containerPoint) {
    const map = MB.map;
    const lp = map.latLngToLayerPoint(latlng);
    const cp = containerPoint || map.latLngToContainerPoint(latlng);
    /* Does an element, as drawn, cover the point? The point is turned back by the element's rotation (about its
     * center, which the rotation keeps in place) and tested against the element's own, unrotated size.
     *
     * Something that lies on the ground - a text, a pinned image, an icon marker - is turned twice: by its own
     * angle, which is in its transform, and by the map's own turn, which is the `rotate` property the stylesheet
     * gives it (.mb-ground-angle) and which no computed transform holds. So the map's angle is put back here. */
    const box = map.getContainer().getBoundingClientRect(), px = box.left + cp.x, py = box.top + cp.y;
    const covers = el => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      let dx = px - (r.left + r.width / 2), dy = py - (r.top + r.height / 2);
      const style = getComputedStyle(el);
      const t = style.transform;
      // The map's own turn, as the stylesheet really gave it to this element (a box being written in holds still).
      const ground = style.rotate && style.rotate !== 'none' ? parseFloat(style.rotate) || 0 : 0;
      if ((t && t !== 'none') || ground) {
        let m = t && t !== 'none' ? new DOMMatrix(t) : new DOMMatrix();
        m.e = 0; m.f = 0; // a translation (text anchoring) is already in the rectangle's position
        if (ground) m = new DOMMatrix().rotate(ground).multiply(m); // the map's turn is laid on first
        const q = m.inverse().transformPoint(new DOMPoint(dx, dy));
        dx = q.x; dy = q.y;
      }
      const w = el.offsetWidth != null ? el.offsetWidth : r.width, h = el.offsetHeight != null ? el.offsetHeight : r.height; // an inline <svg> has no offset size
      return Math.abs(dx) <= w / 2 && Math.abs(dy) <= h / 2;
    };
    const byLayer = {};
    Object.keys(MB.featureLayers).forEach(id => { const f = MB.featureLayers[id]; (byLayer[f.mb.layerId] = byLayer[f.mb.layerId] || []).push(f); });
    const marks = [], shapes = [];
    MB.state.layers.slice().reverse().forEach(l => {
      (byLayer[l.id] || []).slice().reverse().forEach(f => {
        if (!map.hasLayer(f)) return;
        try {
          if (f instanceof MB.kit.Path) { if (MB.kit.hitTest.at(f, lp)) shapes.push(f); }
          else if (f.getLatLng) {
            // what is drawn: the (rotated) image of a pinned SVG or the text box, not the icon's unrotated wrapper
            const el = f.getElement && f.getElement(), shown = el ? Array.from(el.querySelectorAll('img, svg, textarea')) : [];
            if (el && (shown.length ? shown.some(covers) : covers(el))) marks.push(f);
          }
          // ground images: by the four corners they are drawn between, which is what a turned one really covers
          else if (f.getBounds) { if (MB.kit.hitTest.at(f, lp)) shapes.push(f); }
        } catch (e) { /* ignore */ }
      });
    });
    // Markers are in the marker pane, above every shape and image, stacked by the z-index each was given and, at
    // the same z-index, by their order in the pane (the later one on top).
    marks.sort((a, b) => ((b._zIndex || 0) - (a._zIndex || 0)) ||
      (a.getElement().compareDocumentPosition(b.getElement()) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1));
    return marks.concat(shapes);
  };

  let identifyPopup = null, highlighted = null;
  // An open popup's Select buttons follow the selection: none on the object selected, back on one no longer selected
  // (picked elsewhere, Escape, undo) so it can be selected again from here.
  let selectionHooked = false;
  function hookSelection() {
    if (selectionHooked || !MB.on) return;
    selectionHooked = true;
    MB.on('selection', () => {
      const p = identifyPopup, root = p && p.isOpen() && p.getElement();
      if (!root || !p._mbHits) return;
      root.querySelectorAll('[data-select]').forEach(b => { const h = p._mbHits[+b.dataset.select]; b.parentNode.hidden = !!h && h.layer === MB.selected; });
    });
  }
  function clearHighlight() {
    if (!highlighted) return;
    if (highlighted.own) { // the user's object: drawn over it, so its own style is never touched
      if (highlighted.layer.setHighlight) highlighted.layer.setHighlight(false);
      const el = highlighted.layer.getElement && highlighted.layer.getElement();
      if (el) MB.kit.DomUtil.removeClass(el, 'mb-ident-hl');
      highlighted = null;
      return;
    }
    const { ds } = highlighted;
    (highlighted.layers || [highlighted.layer]).forEach(layer => {
      try {
        if (layer.setStyle && layer.feature) layer.setStyle(ds.def.style(layer.feature.properties || {}));
        else if (layer.toggleClass) layer.toggleClass('mb-data-hl', false); // an icon: the map draws it again without it
      } catch (e) { /* ignore */ }
    });
    highlighted = null;
  }
  function highlight(h) {
    clearHighlight();
    if (h.own) {
      if (h.layer.setHighlight) h.layer.setHighlight(true);
      const el = h.layer.getElement && h.layer.getElement();
      if (el) MB.kit.DomUtil.addClass(el, 'mb-ident-hl');
      highlighted = h;
      return;
    }
    const { ds } = h;
    (h.layers || [h.layer]).forEach(layer => {
      try {
        if (layer.setStyle && layer.feature) { layer.setStyle({ weight: 4, color: '#ffd166', opacity: 1, fillOpacity: Math.min(0.5, (ds.def.style(layer.feature.properties || {}).fillOpacity || 0) + 0.25) }); if (layer.bringToFront) layer.bringToFront(); }
        else if (layer.toggleClass) layer.toggleClass('mb-data-hl', true);
      } catch (e) { /* ignore */ }
    });
    highlighted = h;
  }

  // Everything under a click in one popup. opts.own: the user's objects at the point, listed first (their objects
  // draw above the data, so a click on one never reaches the data under it). opts.declination: the magnetic
  // declination at the point too, whether or not its source is on (right-click → Other info). The object in front
  // (the one clicked: listed first) opens expanded; of data alone, only a single entry does (several start collapsed,
  // below). It opens only when there is data at the point, or one of the objects has attributes; the return value
  // says whether it did.
  MB.data.identify = function (latlng, containerPoint, clicked, opts) {
    opts = opts || {};
    let hits = this.featuresAt(latlng, containerPoint);
    if (clicked && clicked.feature && !hits.some(h => h.layer === clicked)) {
      // the layer the map reported (it may be the neighbour of the square that was tapped, when tiled)
      const ds = this.catalog().find(d => d.group && d.group.hasLayer(clicked)) || (MB.imports && MB.imports.sets().find(d => d.group.hasLayer(clicked)));
      if (ds && !ds.def.tiled) hits.unshift({ ds, layer: clicked, props: clicked.feature.properties || {} });
    }
    const point = MB.declination ? MB.declination.identifyHtml(latlng, opts.declination) : ''; // facts about the place itself (opts.declination: also with its source off)
    const hasAttrs = l => !!(l && l.mb && l.mb.attrs && Object.keys(l.mb.attrs).length);
    if (!hits.length && !point && !(opts.own || []).some(hasAttrs)) return false;
    // Polygons that read the same (a LAANC grid square and its neighbour with the same ceiling, tapped near their
    // shared edge) are one entry; it highlights all of them.
    const byText = new Map();
    hits = hits.filter(h => {
      const k = h.ds.def.id + '|' + (h.ds.imp ? MB.uid() : JSON.stringify(h.props)); // (an imported file's features: each its own, however alike)
      const first = byText.get(k);
      if (first) { first.layers.push(h.layer); return false; }
      h.layers = [h.layer];
      byText.set(k, h);
      return true;
    });
    // At most 15 entries; however many objects overlap, at least five places (or all the data) go to the data.
    const own = (opts.own || []).map(layer => ({ own: true, layer }));
    const total = own.length + hits.length;
    const ownShown = own.slice(0, 15 - Math.min(hits.length, Math.max(5, 15 - own.length)));
    hits = ownShown.concat(hits.slice(0, 15 - ownShown.length));
    const label = h => { const d = h.ds.def; try { return d.label ? String(d.label(h.props)) : firstText(h.props); } catch (e) { return ''; } };
    const presenting = MB.presenter && MB.presenter.active;
    const ownSection = (h, i) => {
      const m = h.layer.mb, lay = MB.getLayer(m.layerId), type = MB.typeLabels[m.type] || m.type;
      const name = m.name || (m.type === 'text' ? m.text : '') || type;
      let measure = '';
      try { measure = MB.measureText(h.layer); } catch (e) { /* ignore */ }
      const attrs = Object.keys(m.attrs || {}).slice(0, 20).map(k => [k, String(m.attrs[k])]); // its attributes too
      const rows = [['Type', type], ['Layer', lay ? lay.name : ''], ['Size', measure]].map(([k, v]) => v ? `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>` : '').join('') +
        attrs.map(([k, v]) => v ? `<tr><td>${esc(k)}</td><td>${MB.richValue(v)}</td></tr>` : '').join(''); // (an attribute with formatting: kept, made safe)
      const act = presenting ? '' : `<div class="btn-row"${h.layer === MB.selected ? ' hidden' : ''}><button type="button" class="btn small with-icon" data-select="${i}">${MB.ICON.pointer}Select</button></div>`; // (another object at the point, one under it: to edit it; hidden on the one already selected, while it is: selectionShown)
      const open = i === 0 ? ' open' : ''; // the one in front (listed first) opens: an object clicked
      return `<details class="mb-ident mb-ident-own" name="mb-ident" data-i="${i}"${open}><summary><span class="mb-ident-ds">${esc(lay ? lay.name : 'Your objects')}</span><span class="mb-ident-label">${esc(String(name))}</span></summary><table class="mb-datatable">${rows}</table>${act}</details>`;
    };
    const sections = hits.map((h, i) => {
      if (h.own) return ownSection(h, i);
      const body = popupHtml(h.ds, h.props).replace(/^<div class="mb-popup"><div class="mb-popup-title">[^<]*<\/div>/, '').replace(/<\/div>$/, '');
      const extra = h.ds.def.popupExtra ? `<div class="mb-extra dim" data-extra="${i}">Loading frequencies…</div>` : '';
      return `<details class="mb-ident" name="mb-ident" data-i="${i}"${hits.length === 1 ? ' open' : ''}><summary><span class="mb-ident-ds">${esc(h.ds.def.name)}</span><span class="mb-ident-label">${esc(label(h))}</span></summary>${body}${extra}</details>`;
    }).join('');
    // No header: each entry names its dataset and feature. Several features start collapsed, so the whole list is
    // in view at once (an expanded first entry used to push the others below the popup's scroll); the shared
    // name makes them an accordion. Only a truncated list gets a note.
    const more = total > hits.length ? `<div class="mb-ident-more dim">Showing ${hits.length} of ${total}</div>` : '';
    const html = `<div class="mb-popup mb-identify">${sections}${more}${hits.length && !opts.declination ? point : point.replace('<details ', '<details open ')}</div>`;
    if (identifyPopup && identifyPopup.isOpen()) MB.map.closePopup(identifyPopup);
    // Hand the popup a DOM node, not the HTML string: popup.update() (called when frequencies arrive) builds
    // string content afresh, which would wipe the loaded frequencies, the listeners and the expanded state.
    const content = document.createElement('div'); content.innerHTML = html;
    const popup = identifyPopup = MB.kit.popup({ minWidth: Math.max(160, Math.min(280, MB.map.getSize().x - 72)), maxWidth: Math.max(200, Math.min(400, MB.map.getSize().x - 72)), maxHeight: Math.round(MB.map.getSize().y * 0.6), className: 'mb-data-popup', autoPanPadding: [12, 12] }).setLatLng(latlng).setContent(content.firstElementChild).openOn(MB.map);
    let pinned = hits.length === 1 ? hits[0] : null; // the expanded entry stays highlighted when the pointer leaves the list
    popup.on('remove', () => { pinned = null; clearHighlight(); });
    popup._mbHits = hits;
    hookSelection();
    const root = popup.getElement();
    root.querySelectorAll('[data-select]').forEach(b => b.addEventListener('click', () => {
      if (MB.presenter && MB.presenter.active) return; // a popup opened before presenting: no editing now
      const h = hits[+b.dataset.select];
      MB.map.closePopup(popup);
      // the object may have been deleted (or undone away) since the popup opened
      if (MB.featureLayers[h.layer.mb.id] !== h.layer) { MB.toast('That object no longer exists.'); return; }
      MB.selectFeature(h.layer);
      if (MB.ui && MB.ui.revealFeature) MB.ui.revealFeature(h.layer);
    }));
    root.querySelectorAll('details.mb-ident[data-i]').forEach(d => {
      const h = hits[+d.dataset.i];
      d.addEventListener('mouseenter', () => highlight(h));
      d.addEventListener('mouseleave', () => { if (pinned) highlight(pinned); else clearHighlight(); });
      d.addEventListener('toggle', () => {
        if (d.open) { pinned = h; highlight(h); if (!h.own) MB.data.pick(h); return; }
        if (pinned !== h) return;
        const still = Array.from(root.querySelectorAll('details.mb-ident[data-i][open]')).pop(); // fall back to another entry that is still expanded
        pinned = still ? hits[+still.dataset.i] : null;
        if (d.matches(':hover')) return; // keep the hovered entry lit until the pointer leaves
        if (pinned) highlight(pinned); else clearHighlight();
      });
    });
    hits.forEach((h, i) => {
      if (h.own || !h.ds.def.popupExtra) return;
      Promise.resolve().then(() => h.ds.def.popupExtra(h.props)).then(extraHtml => {
        const el = root.querySelector(`[data-extra="${i}"]`); if (el) { el.outerHTML = extraHtml; if (popup.isOpen()) popup.update(); }
      }).catch(err => { const el = root.querySelector(`[data-extra="${i}"]`); if (el) { el.textContent = 'Frequencies unavailable: ' + err.message; if (popup.isOpen()) popup.update(); } });
    });
    if (pinned) highlight(pinned);
    // Properties shows the expanded entry, or the top-most data feature (not over a selected object of one's own)
    const shown = pinned && !pinned.own ? pinned : hits.find(h => !h.own);
    if (shown && !own.length) MB.data.pick(shown);
    return true;
  };

  /* ---------- a data feature in Properties ----------
   * The feature expanded in the identify popup is described in the Layers tab's Properties: where it comes from,
   * its geometry and measurements, and all its attributes. */

  MB.data.picked = null;
  MB.data.pick = function (h) {
    const was = this.picked;
    if (!h && !was) return;
    if (h && MB.selected) MB.deselect(); // Properties shows one thing: the data feature now
    this.picked = h ? { ds: h.ds, layer: h.layer, layers: h.layers || [h.layer], props: h.props, html: describe(h) } : null;
    MB.emit('datapick', this.picked);
  };
  // The picked feature's description again (its values were edited), without drawing Properties again.
  MB.data.refreshPick = function () { if (this.picked) this.picked.html = describe(this.picked); };

  const PUBLISHERS = { faa: 'FAA UAS Data Delivery System (UDDS)', esri: 'Esri Living Atlas of the World' };
  // Fields that are the service's bookkeeping, not data: object ids, global ids, and the service's own shape
  // measurements (in Web Mercator units, not true ones).
  const BOOKKEEPING = /^(OBJECTID|FID|GLOBAL_?ID|Shape__|Shape_(Area|Length|Leng)$|SHAPE_(AREA|LEN))/i;

  function describe(h) {
    const ds = h.ds, def = ds.def, p = h.props || {};
    const row = (k, v, title) => v == null || v === '' ? '' : `<tr${title ? ` title="${esc(title)}"` : ''}><td>${esc(k)}</td><td>${esc(String(v))}</td></tr>`;
    const date = v => v && v !== 'offline' ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    let label = '';
    try { label = def.label ? String(def.label(p)) : firstText(p); } catch (e) { /* ignore */ }

    // the source
    const publisher = def.publisher || (def.custom ? 'Custom ArcGIS layer' : PUBLISHERS[def.source || (def.group === 'Boundaries' ? 'esri' : '')] || '');
    const service = (ds.meta && ds.meta.serviceName) || ((def.url || '').match(/services\/([^/]+)\/(?:Feature|Map)Server/) || [])[1] || '';
    let host = '';
    try { host = def.custom ? new URL(def.url).hostname : ''; } catch (e) { /* ignore */ }
    const src = [row('Dataset', def.name), row('Publisher', publisher), row('Host', host), row('Service', service.replace(/_/g, ' ')),
      row('Category', def.group), row('Source updated', date(ds.meta && ds.meta.lastEdit)), row('Last checked', date(ds.meta && ds.meta.checkedAt)),
      row('Coordinates', 'WGS 84 (EPSG:4326)')].join('');

    // the geometry: what is loaded now (generalized when zoomed out)
    const geo = (h.layer.feature && h.layer.feature.geometry) || {};
    const kinds = { Polygon: 'Polygon', MultiPolygon: 'Multipart polygon', LineString: 'Line', MultiLineString: 'Multipart line', Point: 'Point', MultiPoint: 'Multipoint' };
    const parts = /^Multi/.test(geo.type) ? (geo.coordinates || []).length : 1;
    let vertices = 0;
    const count = c => { if (typeof c[0] === 'number') vertices++; else c.forEach(count); };
    try { count(geo.coordinates || []); } catch (e) { /* ignore */ }
    let measures = '', where = '';
    try {
      const l = h.layer;
      if (l instanceof MB.kit.Polygon) {
        const ll = l.getLatLngs(), outer = ll.map(x => MB.isLatLng(x[0]) ? x : x[0]); // each part's outer ring
        measures = row('Area', MB.formatArea(MB.polygonArea(ll))) + row('Perimeter', MB.formatDistance(MB.pathLength(MB.isLatLng(ll[0]) ? ll : outer, true)));
      } else if (l instanceof MB.kit.Polyline) measures = row('Length', MB.formatDistance(MB.pathLength(l.getLatLngs())));
      if (l.getBounds) {
        const b = l.getBounds(), c = b.getCenter();
        where = row('Center', MB.formatLatLng(c)) +
          row('Extent', `N ${b.getNorth().toFixed(4)}, S ${b.getSouth().toFixed(4)}, E ${b.getEast().toFixed(4)}, W ${b.getWest().toFixed(4)}`, 'Bounding box, degrees') +
          row('Size', `${MB.formatDistance(MB.kit.latLng(c.lat, b.getWest()).distanceTo(MB.kit.latLng(c.lat, b.getEast())))} × ${MB.formatDistance(MB.kit.latLng(b.getSouth(), c.lng).distanceTo(MB.kit.latLng(b.getNorth(), c.lng)))}`, 'Bounding box, east-west × north-south');
      } else if (l.getLatLng) where = row('Position', MB.formatLatLng(l.getLatLng()));
    } catch (e) { /* ignore */ }
    const level = MB.data.levelFor(def, MB.chosenZoom());
    const generalized = level && level.offset > 0;
    const geom = row('Geometry', kinds[geo.type] || geo.type) + (parts > 1 ? row('Parts', parts) : '') + row('Vertices', vertices ? vertices.toLocaleString() : '') + measures + where;

    // the attributes: the dataset's chosen fields first, then the rest, then what is worked out from them
    const keys = (def.fields || []).filter(k => k in p).concat(Object.keys(p).filter(k => !(def.fields || []).includes(k))).filter(k => !BOOKKEEPING.test(k));
    let attrs = keys.map(k => row(k, fmtVal(k, p[k]))).join('');
    if (def.rows) { try { attrs += def.rows(p).map(([k, v]) => row(k, v)).join(''); } catch (e) { /* ignore */ } }

    return `<div class="panel-head"><h3>${esc(def.name)}</h3><span class="badge">data</span>${MB.iconBtn('close', 'Close', 'data-act="close-data"')}</div>
      ${label ? `<div class="data-pick-label">${esc(label)}</div>` : ''}
      <div class="section"><h3>Source</h3><table class="mb-datatable">${src}</table>${/^https?:\/\//i.test(def.url || '') ? `<div class="btn-row"><a class="btn small with-icon" href="${esc(def.url)}" target="_blank" rel="noopener" title="The service's description, fields and extent">${MB.ICON.external}Service page</a></div>` : ''}</div>
      <div class="section"><h3>Geometry</h3><table class="mb-datatable">${geom}</table>${generalized ? '<p class="note">Measured on the outline loaded at this zoom, simplified for display: zoom in for full detail.</p>' : ''}</div>
      ${def.attrsHtml ? def.attrsHtml(p) : `<div class="section"><h3>Attributes</h3>${attrs ? `<table class="mb-datatable">${attrs}</table>` : '<p class="note">No attributes.</p>'}</div>`}`;
  }

  /* ---------- panel ---------- */
  MB.data.ui = { q: '', filter: 'all', closed: new Set() };
  // Which source blocks (FAA, ADS-B, custom layers...) are collapsed: a convenience of this device.
  try { MB.data.ui.closed = new Set(JSON.parse(localStorage.getItem('gengis.dataClosed') || '[]')); } catch (e) { /* private mode: all open */ }
  MB.data.saveClosed = function () { try { localStorage.setItem('gengis.dataClosed', JSON.stringify(Array.from(this.ui.closed))); } catch (e) { /* ignore */ } };
  // A source block that collapses; a search keeps every block open so its matches show.
  MB.data.sourceOpen = function (key) { return !!this.ui.q.trim() || !this.ui.closed.has(key); };
  // A source's website: an external-link icon inside its block (its heading only opens and closes the block).
  const EXT_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  MB.data.sourceLink = function (src) {
    return src.url ? `<a class="src-link" href="${esc(src.url)}" target="_blank" rel="noopener" title="Open ${esc(src.name)} (website)" aria-label="Open ${esc(src.name)} website">${EXT_ICON}</a>` : '';
  };
  // A dataset's details behind an info icon next to its name (hover, or tap on a touch screen).
  MB.data.infoIcon = function (text) {
    return text ? `<span class="ds-info" tabindex="0" role="img" aria-label="About this source: ${esc(text)}">i</span><span class="ds-tip" role="tooltip">${esc(text)}</span>` : '';
  };

  /* ---------- the panel redrawn in place ----------
   * The panel as drawn and as it would be drawn now have the same shape when the same elements, with the same ids
   * and the same datasets and actions behind them, sit in the same places: then only texts, classes and states
   * differ, and the drawn panel takes them over, its elements (and their listeners) kept. A slider's number box
   * (ui.js) and what it changes on its slider and readout belong to the drawn panel alone. A status line is one
   * piece: its text and icons (empty, plain, or with a zoom icon) are taken over whole, the line itself kept. */
  const KEY_ATTRS = ['id', 'data-id', 'data-imp', 'data-adsb', 'data-ais', 'data-decl', 'data-src', 'data-act', 'data-sub', 'data-adsb-type', 'data-ais-type', 'type', 'name'];
  const kids = (n, drawn) => Array.from(n.childNodes).filter(c => !(drawn && c.nodeType === 1 && c.classList.contains('stepper')));
  const ownAttrs = el => (el.hasAttribute('data-stepper') ? ['step', 'max', 'data-stepper'] : el.classList.contains('val') ? ['hidden'] : []);
  const leaf = el => el.nodeType === 1 && el.classList.contains('dstatus');
  const sameKids = (a, b) => { const ka = kids(a, true), kb = kids(b, false); return ka.length === kb.length && ka.every((c, i) => sameShape(c, kb[i])); };
  function sameShape(a, b) {
    if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return false;
    if (a.nodeType === 1 && KEY_ATTRS.some(k => a.getAttribute(k) !== b.getAttribute(k))) return false;
    return leaf(a) || sameKids(a, b);
  }
  const patchKids = (a, b) => { const kb = kids(b, false); kids(a, true).forEach((c, i) => patchNode(c, kb[i])); };
  function patchNode(a, b) {
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    const own = ownAttrs(a);
    Array.from(b.attributes).forEach(at => { if (!own.includes(at.name) && a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value); });
    Array.from(a.attributes).forEach(at => { if (!own.includes(at.name) && !b.hasAttribute(at.name)) a.removeAttribute(at.name); });
    if (a.nodeName === 'INPUT' && (a.type === 'checkbox' || a.type === 'radio')) a.checked = b.hasAttribute('checked'); // the state, not only the attribute
    else if (a.nodeName === 'OPTION') a.selected = b.hasAttribute('selected');
    if (leaf(a)) { if (a.innerHTML !== b.innerHTML) a.innerHTML = b.innerHTML; return; }
    patchKids(a, b);
  }

  // A section's state beside its heading: a green dot while something in it is active, a red one while nothing is.
  // The words are its tooltip and accessible name.
  MB.data.dotHtml = function (id, state, title) {
    return `<span class="ds-dot ${state}"${id ? ` id="${id}"` : ''} role="img" title="${esc(title)}" aria-label="${esc(title)}"></span>`;
  };
  MB.data.setDot = function (el, state, title) {
    if (!el) return;
    el.classList.toggle('on', state === 'on');
    el.classList.toggle('off', state === 'off');
    if (el.title !== title) { el.title = title; el.setAttribute('aria-label', title); }
  };

  /* ---------- the zoom a source shows from ----------
   * Each source has a default; a number box beside it overrides it on this device (MB.settings.data.minZoom by id; the
   * live sources keep theirs with their other options). Back at the default, nothing is kept. */
  const MIN_Z = 3, MAX_Z = 18;
  MB.data.minZoomOf = function (def) { const m = this.settings.minZoom; return m && m[def.id] != null ? m[def.id] : def.minZoom; };
  MB.data.setMinZoom = function (id, zoom) {
    const ds = this.sets[id], m = this.settings.minZoom = this.settings.minZoom || {};
    if (zoom == null || !ds || zoom === ds.def.minZoom) delete m[id]; else m[id] = zoom;
    this.saveSettings();
    if (ds) this.refresh();
    return ds ? this.minZoomOf(ds.def) : zoom;
  };
  MB.data.minZoomHtml = function (now, dflt, off) {
    return `<div class="row ds-minzoom"><label title="Show this source from this zoom level">Show from ${MB.zoomIcon}</label><input type="number" class="narrow" min="${MIN_Z}" max="${MAX_Z}" step="1" value="${now}" data-act="minzoom" data-keep-focus aria-label="Show from zoom level"${off ? ' disabled' : ''}><span class="note">Default ${dflt}</span><button type="button" class="link" data-act="minzoom-reset"${now !== dflt && !off ? '' : ' hidden'}>Reset</button></div>`; // (Reset hidden, not left out: the row keeps its shape and is patched, focus kept)
  };
  // set(zoom, or null for the default) answers the zoom now in use, for the box.
  MB.data.bindMinZoom = function (item, set) {
    const box = item.querySelector('[data-act="minzoom"]'), reset = item.querySelector('[data-act="minzoom-reset"]');
    if (box) box.addEventListener('change', () => { box.value = set(box.value === '' ? null : Math.max(MIN_Z, Math.min(MAX_Z, Math.round(+box.value)))); });
    // (a typed-in box no longer follows its value attribute; Reset hides itself, so focus goes to the box)
    if (reset) reset.addEventListener('click', () => { const z = set(null); if (box) { box.value = z; box.focus(); } });
  };

  MB.data.renderPanel = async function () {
    const panel = document.getElementById('tab-data');
    if (!panel) return;
    // Don't rebuild while the user is typing in the search box; a later 'data' event will catch up.
    const focused = document.activeElement;
    if (focused && panel.contains(focused) && (focused.id === 'dsSearch' || focused.hasAttribute('data-keep-focus'))) { clearTimeout(this._deferred); this._deferred = setTimeout(() => this.renderPanel(), 1500); return; }
    const ui = this.ui;
    const q = ui.q.trim().toLowerCase();
    const matches = ds => {
      if (ui.filter === 'on' && !ds.enabled) return false;
      if (ui.filter === 'off' && ds.enabled) return false;
      if (!q) return true;
      const d = ds.def;
      return [d.name, d.group, d.desc || '', (d.legend || []).map(x => x[0]).join(' ')].join(' ').toLowerCase().includes(q);
    };
    const bySource = {};
    this.catalog().forEach(ds => {
      if (ds.def.group === 'Boundaries') return; // boundary overlays live in Settings
      const src = ds.def.source || 'custom';
      (bySource[src] = bySource[src] || []).push(ds);
    });
    const zoom = MB.chosenZoom();
    const enabledCount = this.catalog().filter(ds => ds.enabled && ds.def.group !== 'Boundaries').length + (MB.adsb ? MB.adsb.enabledCount() : 0) + (MB.ais ? MB.ais.enabledCount() : 0) + (MB.mavlink ? MB.mavlink.enabledCount() : 0) + (MB.tak && MB.tak.enabledCount ? MB.tak.enabledCount() : 0) + (MB.declination ? MB.declination.enabledCount() : 0) + (MB.imports ? MB.imports.enabledCount() : 0);
    let html = `<div class="panel-head"><h3>Data sources</h3><span class="badge">${enabledCount} on · ${MB.zoomIcon}${MB.formatZoom(zoom)}</span></div>
      <div class="row ds-tools"><input type="text" inputmode="search" enterkeyhint="search" id="dsSearch" placeholder="Search datasets" value="${esc(ui.q)}" spellcheck="false"><select id="dsFilter"><option value="all"${ui.filter === 'all' ? ' selected' : ''}>All</option><option value="on"${ui.filter === 'on' ? ' selected' : ''}>Enabled</option><option value="off"${ui.filter === 'off' ? ' selected' : ''}>Disabled</option></select>${MB.iconBtn('refresh', 'Refresh', 'data-act="check"', '', 'Refresh: check the data services for updates')}${MB.iconBtn('sweep', 'Clear cache', 'data-act="clear"')}</div>
      <div id="dataCacheStats" class="note" style="margin-bottom:10px">${esc(this._cacheText || ' ')}</div>`; // the last count, until a new one is read (an empty line, or a plain space, would collapse and shift the panel)
    const impHtml = MB.imports ? MB.imports.panelHtml(q, ui.filter) : ''; // the user's own files (KML, GeoJSON, shapefiles): first
    html += impHtml;
    const adsbHtml = MB.adsb ? MB.adsb.panelHtml(q, ui.filter) : ''; // live air traffic: its own block, same search and filter
    html += adsbHtml;
    const aisHtml = MB.ais ? MB.ais.panelHtml(q, ui.filter) : ''; // live vessel traffic, the same way
    html += aisHtml;
    const mavHtml = MB.mavlink ? MB.mavlink.panelHtml(q, ui.filter) : ''; // live drones (MAVLink), the same way
    html += mavHtml;
    const takHtml = MB.tak && MB.tak.panelHtml ? MB.tak.panelHtml(q, ui.filter) : ''; // live TAK (contacts, markers and shapes) and its files
    html += takHtml;
    const bfHtml = MB.betaflight ? MB.betaflight.panelHtml(q, ui.filter) : ''; // Betaflight flight logs, opened here
    html += bfHtml;
    const declHtml = MB.declination ? MB.declination.panelHtml(q, ui.filter) : ''; // magnetic declination, computed here
    html += declHtml;
    const custom = bySource.custom || []; // the ArcGIS section, below
    delete bySource.custom;
    const itemHtml = ds => {
      const d = ds.def;
      const shown = ds.enabled ? this.featureCount(ds) : 0;
      let statusLine = '';
      if (ds.enabled) {
        const bits = [];
        if (ds.loading.size) bits.push('loading ' + ds.loading.size + '…');
        if (ds.loading.size && this.pausedFor(ds)) bits.push('the service is over its shared request quota, retrying in ' + this.pausedFor(ds) + ' s');
        if (ds.status) bits.push(ds.status);
        if (!ds.loading.size && !ds.status) bits.push(this.shownText(ds, shown + ' features in view'));
        if (ds.meta && ds.meta.lastEdit && ds.meta.lastEdit !== 'offline') bits.push('source updated ' + new Date(ds.meta.lastEdit).toLocaleDateString());
        if (ds.meta && ds.meta.checkedAt) bits.push('checked ' + ago(ds.meta.checkedAt));
        statusLine = MB.zoomText(bits.join(' · '));
        if (d.extraStatus) { try { statusLine += '<br>' + esc(d.extraStatus()); } catch (e) { /* ignore */ } }
      }
      return `<div class="data-item${ds.enabled ? ' on' : ''}" data-id="${d.id}">
        <div class="ds-head"><label class="check"><input type="checkbox" data-act="toggle"${ds.enabled ? ' checked' : ''}> <span class="dname">${esc(d.name)}</span></label>${this.infoIcon(d.desc)}</div>
        ${d.custom ? `<button class="icon-btn mini danger" data-act="remove" title="Remove this service">${trashIcon}</button>` : ''}
        ${d.subsets
          ? `<div class="subsets">${d.subsets.items.concat(d.subsets.other ? [['__other', d.subsets.other, '#888']] : []).map(([k, t, c, sym]) => `<label class="sub${ds.off.has(k) ? ' off' : ''}"><input type="checkbox" data-sub="${esc(k)}"${ds.off.has(k) ? '' : ' checked'}${ds.enabled ? '' : ' disabled'}>${swatch(c, sym)}${esc(t)}</label>`).join('')}
             <span class="sub-actions"><button type="button" class="link" data-act="sub-all">all</button> · <button type="button" class="link" data-act="sub-none">none</button></span></div>`
          : `<div class="legend">${(d.legend || []).map(([t, c, sym]) => `<span>${swatch(c, sym)}${esc(t)}</span>`).join('')}</div>`}
        ${this.minZoomHtml(this.minZoomOf(d), d.minZoom)}
        <div class="dstatus${ds.error ? ' err' : ''}">${ds.error ? esc(ds.error) : statusLine}</div>
      </div>`;
    };
    let shownTotal = 0;
    Object.keys(bySource).forEach(srcKey => {
      const src = MB.dataSources[srcKey] || { name: srcKey, url: '', note: '' };
      const list = bySource[srcKey].filter(matches);
      if (!list.length) return;
      shownTotal += list.length;
      const groups = {};
      list.forEach(ds => { (groups[ds.def.group] = groups[ds.def.group] || []).push(ds); });
      html += `<details class="ds-source" data-src="${esc(srcKey)}"${this.sourceOpen(srcKey) ? ' open' : ''}><summary class="ds-source-head"><h3>${esc(src.name)}</h3>${(n => this.dotHtml('', n ? 'on' : 'off', n ? n + ' of ' + bySource[srcKey].length + ' on' : 'Off'))(bySource[srcKey].filter(d => d.enabled).length)}</summary>${src.note || src.url ? `<p class="note ds-note">${src.note ? esc(src.note) : ''}${this.sourceLink(src)}</p>` : ''}`;
    Object.keys(groups).forEach(g => {
      html += `<div class="section"><h3>${esc(g)}</h3>`;
      groups[g].forEach(ds => {
        html += itemHtml(ds);
      });
      html += '</div>';
    });
      html += '</details>';
    });
    // ArcGIS layers: the ones added here and the form that adds one, unless a search or a filter asks for something else.
    const arc = custom.filter(matches);
    if (arc.length || (ui.filter === 'all' && (!q || 'arcgis custom feature service layer'.includes(q)))) {
      shownTotal++;
      const on = custom.filter(d => d.enabled).length, dot = !custom.length ? ['off', 'No layers added'] : on ? ['on', on + ' of ' + custom.length + ' on'] : ['off', 'Off'];
      html += `<details class="ds-source" data-src="custom"${this.sourceOpen('custom') ? ' open' : ''}><summary class="ds-source-head"><h3>${esc(MB.dataSources.custom.name)}</h3>${this.dotHtml('', dot[0], dot[1])}</summary>`;
      if (arc.length) html += `<div class="section">${arc.map(itemHtml).join('')}</div>`;
      html += `<div class="section"><h3>Add a layer</h3><p class="note">Any public ArcGIS Feature Service layer.</p>
      <form id="dataCustomForm">
        <div class="row"><label>Name</label><input type="text" name="name" required placeholder="Layer name"></div>
        <div class="row"><label>URL</label><input type="text" name="url" required placeholder="https://…/FeatureServer/0" title="Any public ArcGIS Feature Service layer"></div>
        <div class="row"><label>Color</label><input type="color" name="color" value="#4f8cff"><label style="flex:0 0 auto">Min ${MB.zoomIcon}</label><input type="number" name="minZoom" class="narrow" min="3" max="16" value="8"></div>
        <label class="check"><input type="checkbox" name="point"> Points</label>
        <div class="btn-row"><button class="btn small primary with-icon" type="submit">${MB.ICON.plus}Add layer</button></div>
      </form>
    </div></details>`;
    }
    if (!shownTotal && !impHtml && !adsbHtml && !aisHtml && !mavHtml && !takHtml && !bfHtml && !declHtml) html += '<p class="note">No datasets match.</p>';
    // Most redraws only change a status line, a count or a box's state: those are patched in place, so the scroll,
    // an open dropdown and a hovered row stay as they are. A change of what is listed (a search, a filter, a dataset
    // added or removed) builds the panel again.
    if (this._panelHtml === html && panel.firstElementChild) { await this.updateCacheStats(); return; }
    const next = document.createElement('div');
    next.innerHTML = html;
    if (this._panelHtml && panel.firstElementChild && sameKids(panel, next)) { // the panel's content, not the panel itself
      patchKids(panel, next);
      this._panelHtml = html;
      await this.updateCacheStats();
      return;
    }
    this._panelHtml = html;
    panel.innerHTML = html;

    const search = panel.querySelector('#dsSearch');
    search.addEventListener('input', () => { ui.q = search.value; clearTimeout(this._searchTimer); this._searchTimer = setTimeout(() => { if (document.activeElement === search) { const pos = search.selectionStart; search.blur(); this.renderPanel().then(() => { const el = document.getElementById('dsSearch'); if (el) { el.focus(); el.setSelectionRange(pos, pos); } }); } else this.renderPanel(); }, 350); });
    panel.querySelector('#dsFilter').addEventListener('change', e => { ui.filter = e.target.value; this.renderPanel(); });
    panel.querySelector('[data-act="check"]').addEventListener('click', async () => { if (!this.catalog().some(ds => ds.enabled)) { /* checked now: the panel may have been patched since it was built */ MB.toast('Enable a dataset first'); return; } MB.toast('Checking data services…'); await this.checkAll(true); MB.toast('Update check finished'); });
    panel.querySelector('[data-act="clear"]').addEventListener('click', async () => { if (await MB.ask('Delete all cached data-layer content on this device? It is downloaded again as needed.', 'Clear cache', 'Cancel', { danger: true, yesIcon: 'sweep' })) { await this.clearCache(); MB.toast('Cache cleared'); } });
    if (MB.imports) MB.imports.bindPanel(panel);
    if (MB.adsb) MB.adsb.bindPanel(panel);
    if (MB.ais) MB.ais.bindPanel(panel);
    if (MB.mavlink) MB.mavlink.bindPanel(panel);
    if (MB.tak && MB.tak.bindPanel) MB.tak.bindPanel(panel);
    if (MB.betaflight) MB.betaflight.bindPanel(panel);
    if (MB.declination) MB.declination.bindPanel(panel);
    panel.querySelectorAll('details.ds-source[data-src]').forEach(d => d.addEventListener('toggle', () => {
      if (ui.q.trim()) return; // opened by a search, not by the user
      if (d.open) ui.closed.delete(d.dataset.src); else ui.closed.add(d.dataset.src);
      this.saveClosed();
    }));
    panel.querySelectorAll('.ds-info').forEach(i => i.addEventListener('click', e => e.preventDefault()));
    panel.querySelectorAll('.data-item[data-id]').forEach(item => {
      const id = item.dataset.id;
      item.querySelector('[data-act="toggle"]').addEventListener('change', () => this.toggle(id));
      this.bindMinZoom(item, v => this.setMinZoom(id, v));
      item.querySelectorAll('input[data-sub]').forEach(cb => cb.addEventListener('change', () => this.setSubset(id, cb.dataset.sub, cb.checked)));
      const ds = this.sets[id];
      const allKeys = () => ds.def.subsets ? ds.def.subsets.items.map(i => i[0]).concat(ds.def.subsets.other ? ['__other'] : []) : [];
      const subAll = item.querySelector('[data-act="sub-all"]'), subNone = item.querySelector('[data-act="sub-none"]');
      if (subAll) subAll.addEventListener('click', () => allKeys().forEach(k => this.setSubset(id, k, true)));
      if (subNone) subNone.addEventListener('click', () => allKeys().forEach(k => this.setSubset(id, k, false)));
      const rm = item.querySelector('[data-act="remove"]');
      if (rm) rm.addEventListener('click', () => {
        const cid = id.replace(/^custom:/, '');
        this.disable(id);
        MB.settings.dataServices = (MB.settings.dataServices || []).filter(c => c.id !== cid);
        this.setMinZoom(id, null);
        MB.saveSettings();
      });
    });
    const customForm = panel.querySelector('#dataCustomForm'); // (not there while a search or a filter hides its section)
    if (customForm) customForm.addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target.elements;
      const url = f.url.value.trim();
      if (!/^https?:\/\//i.test(url) || !/FeatureServer\/\d+/i.test(url)) { MB.toast('URL must be a web address (https://…) ending with /FeatureServer/<layer id>'); return; }
      MB.settings.dataServices = MB.settings.dataServices || [];
      const entry = { id: MB.uid(), name: f.name.value.trim(), url, color: f.color.value, minZoom: +f.minZoom.value || 8, point: f.point.checked };
      MB.settings.dataServices.push(entry);
      MB.saveSettings();
      this.enable('custom:' + entry.id);
    });

    await this.updateCacheStats();
  };

  // The cache line under the panel's buttons, read again after each redraw (kept for the next one).
  MB.data.updateCacheStats = async function () {
    const st = await this.cacheStats();
    this._cacheText = st.cells ? `Cache: ${st.cells} area${st.cells > 1 ? 's' : ''} stored` + (st.bytes ? ` · ~${(st.bytes / 1048576).toFixed(1)} MB used by this app` : '') : 'Cache: empty';
    const el = document.getElementById('dataCacheStats');
    if (el && el.textContent !== this._cacheText) el.textContent = this._cacheText;
  };

  // "Map overlays" section in the Settings tab: boundary layers and place names.
  MB.data.renderOverlays = function () {
    const box = document.getElementById('overlaySection');
    if (!box) return;
    const list = this.catalog().filter(ds => ds.def.group === 'Boundaries');
    box.innerHTML = list.map(ds => {
      const d = ds.def;
      let status = '';
      if (ds.enabled) {
        if (ds.error) status = ds.error;
        else if (ds.loading.size) status = 'loading…';
        else status = ds.status || this.shownText(ds, this.featureCount(ds) + ' in view');
      }
      return `<div class="overlay-item"><label class="check" style="margin:0"><input type="checkbox" data-id="${d.id}"${ds.enabled ? ' checked' : ''}> <span>${esc(d.name)}</span></label>
        <div class="note" style="margin-left:23px">${esc(d.desc || '')}${status ? ' <span class="dim">· ' + esc(status) + '</span>' : ''}</div></div>`;
    }).join('') + (MB.places ? MB.places.overlayHtml() : '');
    box.querySelectorAll('input[data-id]').forEach(cb => cb.addEventListener('change', () => this.toggle(cb.dataset.id)));
    if (MB.places) MB.places.bindOverlays(box);
  };
  MB.data.renderOverlaysSoon = MB.debounce(() => MB.data.renderOverlays(), 250);

  // Settings → Data sources: how the data layers look and how long their downloads are kept.
  MB.data.renderSettingsSection = function () {
    const box = document.getElementById('dataSettingsSection');
    if (!box) return;
    const s = this.settings;
    box.innerHTML = `<div class="field"><label class="field-label" for="dataOpacity">Data opacity</label>
        <div class="row"><input type="range" id="dataOpacity" min="0.1" max="1" step="0.05" value="${s.opacity}"><span class="val" id="dataOpacityVal">${Math.round(s.opacity * 100)}%</span></div></div>
      <div class="field"><label class="field-label" for="dataCheck">Check for updates</label><select id="dataCheck" aria-describedby="dataCheckHint">${[1, 3, 6, 12, 24].map(h => `<option value="${h}"${+s.checkHours === h ? ' selected' : ''}>Every ${h} h</option>`).join('')}</select>
        <p class="field-hint" id="dataCheckHint">Each service's last-edit stamp is compared; changed datasets are downloaded again.</p></div>
      <div class="field"><label class="field-label" for="dataMaxAge">Keep cache</label><select id="dataMaxAge" aria-describedby="dataMaxAgeHint">${[1, 3, 7, 14, 30].map(dd => `<option value="${dd}"${+s.maxAgeDays === dd ? ' selected' : ''}>${dd} day${dd > 1 ? 's' : ''}</option>`).join('')}</select>
        <p class="field-hint" id="dataMaxAgeHint">Cached areas older than this are refreshed.</p></div>`;
    box.querySelector('#dataOpacity').addEventListener('input', e => { s.opacity = +e.target.value; box.querySelector('#dataOpacityVal').textContent = Math.round(s.opacity * 100) + '%'; this.applyOpacity(); });
    box.querySelector('#dataOpacity').addEventListener('change', () => this.saveSettings());
    box.querySelector('#dataCheck').addEventListener('change', e => { s.checkHours = +e.target.value; this.saveSettings(); });
    box.querySelector('#dataMaxAge').addEventListener('change', e => { s.maxAgeDays = +e.target.value; this.saveSettings(); });
  };

  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }
  // A legend swatch: a color square, or a sample of the chart symbol (css: i.sym-*) in that color.
  const swatch = (c, sym) => sym ? `<i class="sym sym-${esc(sym)}" style="--c:${esc(c)}"></i>` : `<i style="background:${esc(c)}"></i>`;
  const trashIcon = MB.ICON.trash; // (the app's one bin icon: util.js)

  MB.data.renderPanelSoon = MB.debounce(() => MB.data.renderPanel(), 250);
})(window.MB);
