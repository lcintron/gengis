/* GenGIS - the end-to-end tests' window onto the map (tests/e2e). Nothing in the app calls any of this.
 * These helpers answer, in the map library's own terms, what a test asks about the map and an object on it ("is the
 * app ready?", "is this object displayed?", "where would a click pick it?", "where are its vertices?"), and a few of
 * them act: they put the map at a known view, or the caret into a text's box, as a test needs before it can go on.
 * No spec names the map library (tests/parity.test.js holds them to that), so when the library changes, only these
 * bodies change and the specs stay as they are. */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const at = id => MB.featureLayers[id] || null;
  const cp = ll => { const p = MB.map.latLngToContainerPoint(ll); return { x: p.x, y: p.y }; };
  // Every vertex of an object, however deeply its rings and parts are nested.
  function flatten(ll, out) {
    if (MB.isLatLng(ll)) out.push(ll); else (ll || []).forEach(x => flatten(x, out));
    return out;
  }
  // Where an object's points are, as the map holds them.
  function latlngs(id) {
    const l = at(id);
    if (!l) return [];
    if (l.getLatLngs) return flatten(l.getLatLngs(), []);
    if (l.getLatLng) return [l.getLatLng()];
    return [MB.svgCenter(l)];
  }
  // The element the map really draws an object with: a text's box, and for a marker or an image the drawing inside
  // the box the map places (that is what carries the turn). A line or a shape has no element of its own here.
  function drawnEl(l) {
    const t = l && l.mb && l.mb.type;
    if (t === 'text') return (l.pm && l.pm.textArea) || null;
    if (t !== 'marker' && t !== 'svg') return null;
    const el = l.getElement ? l.getElement() : null;
    if (!el) return null;
    return (el.querySelector && el.querySelector('img, svg')) || el;
  }
  // What an element covers, in pixels relative to #map.
  function elBox(el) {
    const r = el.getBoundingClientRect(), m = MB.map.getContainer().getBoundingClientRect();
    return { x: r.left - m.left + r.width / 2, y: r.top - m.top + r.height / 2 };
  }

  MB.test = {
    engine: 'leaflet',

    // The app is ready for a test to act on it: start-up has settled, this tab owns the open project (so nothing it
    // does can be undone by a load), and the splash no longer takes the pointer events meant for the map.
    ready() {
      const splash = document.getElementById('splash');
      if (splash && !splash.classList.contains('hide')) return false;
      return !!(MB.map && MB.projects && MB.projects.ready && MB.projects.owns());
    },

    // The object is displayed (its own eye, its layer's and any zoom rule allowing it).
    onMap(id) { const l = at(id); return !!(l && MB.map.hasLayer(l)); },

    // Every object the app is holding, drafts and all: more than the project saves while a text box is being
    // written in, so a box left behind off the map shows up here.
    ids() { return Object.keys(MB.featureLayers); },
    objects() { return Object.keys(MB.featureLayers).length; },

    // How many of them are displayed and lie inside the view - the work the map is really doing, which is what the
    // performance runs (tests/perf) are measuring and have to state before they can mean anything. By each object's
    // own middle, which is where the map draws it.
    inView() {
      const box = MB.map.getBounds();
      return Object.keys(MB.featureLayers).filter(id => {
        const l = MB.featureLayers[id];
        if (!MB.map.hasLayer(l)) return false;
        const c = MB.featureCenter(l);
        return !!c && box.contains(c);
      }).length;
    },

    // How many aircraft the live feed has drawn on the map (js/adsb.js): one icon each, placed by the map. Asked
    // here and not by a selector, because another engine may not draw them as elements of the page at all.
    aircraft() { return MB.map.getContainer().querySelectorAll('.mb-ac').length; },

    // Where the map is looking, and putting it somewhere exactly (no animation: the view is there when this returns).
    // The zoom is the app's own zoom number - the one project files, zoom rules and the status line use, where a whole
    // level is a whole level of tiles - so specs never carry a number of any engine's own: a later body translates it.
    view() { const c = MB.map.getCenter(); return { lat: c.lat, lng: c.lng, zoom: MB.map.getZoom() }; },
    setView(lat, lng, zoom) { MB.map.setView([lat, lng], zoom, { animate: false }); },
    // Whether the map is still on its way somewhere (a zoom animation, the glide a drag leaves behind). A zoom asked
    // for in this frame only starts on the next one, so a test waits a frame or two before reading this.
    moving() { return !!(MB.map._animatingZoom || (MB.map._panAnim && MB.map._panAnim._inProgress)); },

    // How large the map holds itself to be, in pixels. Only the map knows: told nothing of a resize (the side panel
    // opening, a phone turned sideways) it goes on drawing for the size it had, while its element is another one.
    size() { const s = MB.map.getSize(); return { x: s.x, y: s.y }; },

    toPoint(lat, lng) { return cp(L.latLng(lat, lng)); },
    toLatLng(x, y) { const ll = MB.map.containerPointToLatLng(L.point(x, y)); return { lat: ll.lat, lng: ll.lng }; },

    // Every vertex of an object, in pixels relative to #map; one point for a point object.
    vertices(id) { return latlngs(id).map(cp); },
    // The same points on the ground: what the app's own geometry helpers (MB.rectRing, MB.isRectRing) read. Every
    // ring and part comes back as one flat list, which is a rectangle's or a simple shape's corners; a shape with a
    // hole comes back as its outline and its hole together.
    ring(id) { return latlngs(id).map(p => ({ lat: p.lat, lng: p.lng })); },

    // The middle of the object, in pixels relative to #map.
    center(id) { const l = at(id), c = l && MB.featureCenter(l); return c ? cp(c) : null; },

    // How far the object is turned, in degrees: its own angle where it has one (a text, an image, an icon marker),
    // otherwise the angle its first edge lies at (a rectangle, a shape). This is the angle the project keeps.
    angle(id) {
      const l = at(id);
      if (!l) return 0;
      return MB.hasRotation(l) ? MB.getRotation(l) : MB.ringAngle(MB.test.ring(id));
    },

    // How far the object's drawing is really turned on screen, from the element the map put there: what the eye
    // sees, which is not the same question as the angle above (an object can hold an angle nothing draws).
    // Null, never 0, wherever this cannot be read, so that "it is not turned" can never pass on a question that was
    // never answered: an object drawn by its points (a line, a shape), one with nothing on the map to measure (a
    // text on a hidden layer: its box is not there), and an icon marker still drawn as a placeholder dot because the
    // icon set has not loaded - the drawing that would carry its turn does not exist yet.
    shownAngle(id) {
      const l = at(id), el = drawnEl(l);
      if (!el || !el.isConnected || !el.getClientRects().length) return null;
      const m = l.mb;
      if (m.type === 'marker' && MB.markerShape(m.style) === 'icon' && !MB.iconInner(m.style.markerIcon)) return null;
      const t = getComputedStyle(el).transform;
      if (!t) return null; // (an element outside the page answers nothing at all)
      if (t === 'none') return 0;
      const mx = new DOMMatrixReadOnly(t);
      return MB.normAngle(Math.atan2(mx.b, mx.a) * 180 / Math.PI);
    },

    // A point where a click picks the object.
    hitPoint(id) {
      const l = at(id);
      if (!l) return null;
      const m = l.mb, t = m.type;
      if (t === 'marker') { // a pin stands on its point: its head is above it; the small shapes sit on theirs
        const p = cp(l.getLatLng());
        return MB.markerShape(m.style) === 'pin' ? { x: p.x, y: p.y - 18 } : p;
      }
      if (t === 'text') { const ta = l.pm && l.pm.textArea; return ta ? elBox(ta) : cp(l.getLatLng()); } // the middle of its box
      if (t === 'svg') return m.svg && m.svg.mode === 'ground' ? MB.test.center(id) : cp(MB.svgCenter(l));
      if (t === 'circle') return cp(MB.destination(l.getLatLng(), 90, l.getRadius())); // on its edge, due east
      const v = MB.test.vertices(id); // a line, shape or stroke: the middle of its first edge
      if (v.length > 1) return { x: (v[0].x + v[1].x) / 2, y: (v[0].y + v[1].y) / 2 };
      return v[0] || null;
    },

    // The box a text is typed in, while it is on the map.
    textBox(id) { const l = at(id); return (l && l.pm && l.pm.textArea) || null; },

    // Select the text and put the caret in its box, as a click into it leaves things.
    focusText(id) {
      const l = at(id);
      if (!l) return false;
      MB.selectFeature(l);
      try { l.pm.focus(); } catch (e) { return false; }
      return true;
    },

    // How many draw-tool cursor markers follow the pointer (one while a tool is armed, none otherwise).
    drawCursors() { return MB.map.getContainer().querySelectorAll('.cursor-marker').length; },

    // What "my location" has drawn: where the position is, the dot, the ring of its accuracy and how wide that ring
    // is on the ground, in meters (null before the first fix). Neither the dot nor the ring is an object of the
    // project, so nothing else can see them, and the position itself is held as the library's own kind of point.
    location() {
      const lo = MB.locate;
      if (!lo || !lo.fix) return null;
      return {
        at: { lat: lo.fix.latlng.lat, lng: lo.fix.latlng.lng },
        dot: !!(lo.dot && MB.map.hasLayer(lo.dot)),
        ring: !!(lo.ring && MB.map.hasLayer(lo.ring)),
        accuracy: lo.ring ? lo.ring.getRadius() : null
      };
    },

    // The corners of the outline a search drew around an MGRS square, on the ground (null: none drawn). It belongs
    // to no project either, and a shape has no element of its own a test could find.
    searchOutline() {
      const o = MB.search && MB.search.outline;
      return o && MB.map.hasLayer(o) ? flatten(o.getLatLngs(), []).map(p => ({ lat: p.lat, lng: p.lng })) : null;
    },

    // Which tile of the base map's own grid covers a point, as the map is asking for tiles now. Not the test's own
    // arithmetic: the map's zoom can sit between two levels while tiles only exist at whole ones, and a 512 px
    // provider's grid is one level coarser than the map's zoom, so only the base map can answer this.
    tileCover(lat, lng) {
      const base = MB.baseLayer;
      if (!base || base._tileZoom == null) return null;
      const p = MB.map.project(L.latLng(lat, lng), base._tileZoom).unscaleBy(base.getTileSize()).floor();
      return { x: p.x, y: p.y, z: base._getZoomForUrl() }; // z: the level the address names (512 px: one less)
    },

    // The URLs the base map uses for grid tile x, y of its own grid (MB.test.tileCover), at the zoom it is asking
    // for tiles at now - not the map's own zoom, which can sit between two levels (a blended source: one URL per
    // sublayer that covers this zoom).
    tileUrls(x, y) {
      const base = MB.baseLayer;
      if (!base) return [];
      if (MB.BlendedTileLayer && base instanceof MB.BlendedTileLayer) {
        const uz = base._getZoomForUrl();
        return base._subs.filter(s => uz >= s.minZoom && uz <= s.maxZoom).map(s => base.subUrl(s, x, y, uz));
      }
      const coords = L.point(x, y); // the grid tile, as the map names one: its place in the grid and which grid
      coords.z = base._tileZoom;
      return [base.getTileUrl(coords)];
    },

    // TEMPORARY, for the move to the next map engine. The addresses the engine drawing today would ask a WMS server
    // for, tile by tile, and whether the app's own address work (js/tiles.js) says the same thing - to the
    // character, because the last digit of a bounding box is part of the address an offline area is kept under.
    // It draws nothing: a layer of the engine's is built on a map of its own, off screen, so the base map on the
    // real map is left where it is, and the layer is put at each tile's own level before it is asked (the engine
    // reads the level off the layer, not off the tile). A spec can only ask this through a hook, because asking it
    // means naming the engine. This hook and the fixture it writes (tests/fixtures/tiles/wms-engine.json) are
    // deleted with the engine - after which that fixture is the only witness left to the addresses the app owes
    // every area already downloaded.
    wmsEngineUrls(key, tiles, withUrls) {
      const A = MB.tileAddress, spec = A.spec(key), layer = MB.buildBaseLayer(key);
      if (!spec || !layer) return null;
      if (!this.wmsEngineMap) {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:-9999px;top:0;width:256px;height:256px';
        document.body.appendChild(box);
        this.wmsEngineMap = L.map(box, { center: [0, 0], zoom: 1, zoomAnimation: false, fadeAnimation: false, attributionControl: false, zoomControl: false });
      }
      layer.addTo(this.wmsEngineMap);
      const out = { n: 0, diff: 0, first: [], spec: JSON.parse(JSON.stringify(spec)), urls: withUrls ? [] : null };
      for (const [x, y, z] of tiles) {
        const mapZoom = z - (spec.options.zoomOffset || 0); // the map's own zoom, whose level is z
        layer._tileZoom = mapZoom;
        const world = this.wmsEngineMap.getPixelWorldBounds(mapZoom);
        if (world) layer._globalTileRange = layer._pxBoundsToTileRange(world);
        const coords = L.point(x, y);
        coords.z = mapZoom;
        let engine, mine;
        try { engine = layer.getTileUrl(coords); } catch (e) { engine = 'THROWS ' + e.message; }
        try { mine = A.urlsAt(spec, x, y, z)[0]; } catch (e) { mine = 'THROWS ' + e.message; }
        out.n++;
        if (out.urls) out.urls.push(engine);
        if (engine !== mine) { out.diff++; if (out.first.length < 4) out.first.push({ x, y, z, engine, mine }); }
      }
      this.wmsEngineMap.removeLayer(layer);
      return out;
    },

    // TEMPORARY, with the hook above: every name the engine takes as an option of its own tile layer rather than as
    // a WMS request parameter, so that the list the app keeps (js/mapsources.js) can be read against the engine
    // itself and not only against a second copy of it written by hand. Deleted with the engine - after that the list
    // is the app's own, and tests/offline.test.js is what holds it to account.
    wmsEngineOptionNames() {
      const names = [];
      for (const name in L.TileLayer.WMS.prototype.options) names.push(name);
      return names;
    },

    // The tile URLs an offline download of the view as it stands would store, for zooms zMin to zMax: the keys the
    // service worker then answers the map's own tile requests from (js/offline.js), so a download of what is on
    // screen must cover every address the map asks for.
    offlineUrls(zMin, zMax) {
      if (!MB.offline || !MB.tileAddress) return [];
      const urls = MB.offline.areaUrls({ basemap: MB.state.basemap, bounds: MB.tileAddress.box(MB.map.getBounds()), zMin, zMax });
      return urls ? Array.from(urls) : [];
    },

    // The height of the ground at a point, in meters (null: no data, or the feature is off), looked up at the detail
    // the map's zoom calls for - the same tile the status line reads. And: nothing left to ask for or to wait for,
    // which is what a spec waits on instead of sleeping.
    elevation(lat, lng) { return MB.elevation.at(lat, lng, { zoom: MB.map.getZoom() }); },
    elevationIdle() { return MB.elevation.idle(); },

    // Whether the map kit (js/mapkit, MB.kit) answers what the library running the map answers, input for input:
    // the list of the ones that disagree, which is empty while the two agree. Only the browser can ask this - the
    // library is the one on the page, with a live map under it - so it is asked here and nowhere else.
    //
    // TEMPORARY. This hook and its one case (tests/e2e/mapkit.spec.js) are deleted in the commit that makes window.L
    // an alias of MB.kit: from then on the kit *is* the library and there is nothing left to compare.
    kitAgrees() { return kitMismatches(); }
  };

  /* ---------------------------------------------------------------- the map kit against the live library
   * TEMPORARY, and deleted with MB.test.kitAgrees above.
   *
   * Every case below is one question put to both: to MB.kit (js/mapkit), and to Leaflet as the page has loaded it.
   * Every answer must be the same answer, bit for bit: the kit's formulas are the library's own, operation for
   * operation, so there is nothing for a margin to forgive. The few questions that cannot be exact say so where
   * they are asked, with the margin and the reason (there is one, the circles below).
   *
   * The places include the antimeridian, both poles, latitudes past the clamp the square world ends at, longitudes
   * past a whole turn, and a place a ten-millionth of a degree from Null Island; the zooms include fractional ones,
   * which is where a map sits mid-animation. */
  const KIT_TOL = 0;
  const KIT_PLACES = [
    [0, 0], [40.7128, -74.006], [-33.8688, 151.2093], [51.5074, -0.1278], [-54.8019, -68.303],
    [85.0511287798, 180], [-85.0511287798, -180], [85.0511287798, -180], [89.9, 179.9999],
    [90, 0], [-90, 0], [86, 200], [-86, -200], [0, 181], [0, -181], [0, 360], [45, 540], [1e-7, -1e-7]
  ];
  const KIT_ZOOMS = [0, 0.5, 1, 3.25, 7, 12, 12.5, 17, 19, 22];

  function kitMismatches() {
    const out = [], K = MB.kit;
    if (!K) return ['MB.kit is not loaded'];

    const near = (a, b, tol) => a === b ||
      (typeof a === 'number' && typeof b === 'number' &&
        ((Number.isNaN(a) && Number.isNaN(b)) ||
          Math.abs(a - b) <= (tol === undefined ? KIT_TOL : tol)));

    // Any value as something comparable, whichever of the two made it: a place, a box of ground, a pixel, a list, or
    // a plain value. (Both libraries' own kinds are read by the names they answer to, never by identity.)
    function plain(v) {
      if (v === null || v === undefined || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(plain);
      if (typeof v.getSouthWest === 'function') {
        return v.isValid() ? { sw: plain(v.getSouthWest()), ne: plain(v.getNorthEast()) } : 'no box';
      }
      if ('lat' in v && 'lng' in v) {
        return v.alt === undefined ? { lat: v.lat, lng: v.lng } : { lat: v.lat, lng: v.lng, alt: v.alt };
      }
      if ('x' in v && 'y' in v) return { x: v.x, y: v.y };
      const o = {};
      Object.keys(v).sort().forEach(k => { o[k] = plain(v[k]); });
      return o;
    }

    const show = v => { try { return JSON.stringify(v); } catch (e) { return String(v); } };

    // Both answers walked together; a difference anywhere is written down with the question that found it.
    function walk(what, a, b, tol) {
      if (near(a, b, tol)) return;
      if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
        const keys = Object.keys(a).concat(Object.keys(b).filter(k => !(k in a))); // (both sides' names, each once)
        keys.forEach(k => walk(what + '.' + k, a[k], b[k], tol));
        return;
      }
      out.push(what + ': the kit says ' + show(a) + ', the library says ' + show(b));
    }

    // One question, asked of each. A throw is an answer too: both throwing is agreement, one throwing is not. A
    // margin of its own is given only where the formula itself amplifies the last bits of a float (see the circles).
    function ask(what, kitFn, libFn, tol) {
      let a, b;
      try { a = plain(kitFn()); } catch (e) { a = 'throws'; }
      try { b = plain(libFn()); } catch (e) { b = 'throws'; }
      walk(what, a, b, tol);
    }

    /* ---- a place on the ground, however it is written */
    const WRITTEN = [
      ['two numbers', [40.5, -74.25]], ['two numbers as words', ['40.5', '-74.25']],
      ['one number', [40.5]], ['an array', [[40.5, -74.25]]], ['an array with a height', [[40.5, -74.25, 120]]],
      ['an array of one', [[40.5]]], ['an array of four', [[1, 2, 3, 4]]], ['an array of arrays', [[[1, 2], [3, 4]]]],
      ['an object', [{ lat: 40.5, lng: -74.25 }]], ['an object with lon', [{ lat: 40.5, lon: -74.25 }]],
      ['an object with a height', [{ lat: 40.5, lng: -74.25, alt: 120 }]],
      ['an object with a height of zero', [{ lat: 40.5, lng: -74.25, alt: 0 }]],
      ['an object with no longitude', [{ lat: 40.5 }]], ['nothing', [null]], ['nothing at all', [undefined]],
      ['not a number', [NaN, 0]], ['a word', ['north', 'west']]
    ];
    WRITTEN.forEach(c => ask('latLng from ' + c[0], () => K.latLng.apply(null, c[1]), () => L.latLng.apply(null, c[1])));
    KIT_PLACES.forEach(p => ask('latLng ' + p, () => K.latLng(p[0], p[1]), () => L.latLng(p[0], p[1])));

    /* ---- what a place answers */
    KIT_PLACES.forEach(p => {
      const kll = () => K.latLng(p[0], p[1]), lll = () => L.latLng(p[0], p[1]);
      ask('wrap ' + p, () => kll().wrap(), () => lll().wrap());
      ask('clone ' + p, () => kll().clone(), () => lll().clone());
      ask('toBounds(1000) ' + p, () => kll().toBounds(1000), () => lll().toBounds(1000));
      ask('toBounds(0) ' + p, () => kll().toBounds(0), () => lll().toBounds(0));
      KIT_PLACES.forEach(q => {
        ask('distanceTo ' + p + ' -> ' + q, () => kll().distanceTo(q), () => lll().distanceTo(q));
        ask('ground distance ' + p + ' -> ' + q, () => K.distance(p, q), () => MB.map.distance(p, q));
        ask('equals ' + p + ' == ' + q, () => kll().equals(q), () => lll().equals(q));
        ask('equals to 0.01 ' + p + ' == ' + q, () => kll().equals(q, 0.01), () => lll().equals(q, 0.01));
      });
    });

    /* ---- the projection, at the map's own zoom numbers */
    KIT_ZOOMS.forEach(z => {
      ask('world pixels at ' + z, () => K.scale(z), () => MB.map.getPixelWorldBounds(z).getSize().x);
      // (the library's own round trip, not the zoom itself: going out to pixels and back loses a bit at a
      // fractional zoom, and what matters is that it loses the same bit)
      ask('the zoom that many pixels is at ' + z,
        () => K.zoomForScale(K.scale(z)),
        () => MB.map.options.crs.zoom(MB.map.options.crs.scale(z)));
      KIT_PLACES.forEach(p => {
        ask('project ' + p + ' at ' + z, () => K.project(p, z), () => MB.map.project(L.latLng(p[0], p[1]), z));
        const px = MB.map.project(L.latLng(p[0], p[1]), z);
        ask('unproject ' + p + ' at ' + z, () => K.unproject([px.x, px.y], z), () => MB.map.unproject(L.point(px.x, px.y), z));
      });
      [[0, 0], [1, 1], [-5.5, 12.25], [1e7, -1e7]].forEach(xy => {
        ask('unproject the pixel ' + xy + ' at ' + z, () => K.unproject(xy, z), () => MB.map.unproject(L.point(xy[0], xy[1]), z));
      });
    });
    // and the projection in meters, which the shape arithmetic reads (js/geometry.js)
    KIT_PLACES.forEach(p => {
      ask('mercator ' + p, () => K.mercator(K.latLng(p)), () => L.Projection.SphericalMercator.project(L.latLng(p)));
      const m = L.Projection.SphericalMercator.project(L.latLng(p));
      ask('unmercator ' + p, () => K.unmercator(K.point(m.x, m.y)), () => L.Projection.SphericalMercator.unproject(L.point(m.x, m.y)));
    });

    /* ---- a box of ground */
    const BOXES = [
      ['an ordinary box', [[40.4, -74.3], [41, -73.6]]],
      ['a box of no size', [[40.4, -74.3], [40.4, -74.3]]],
      ['a box with its corners the wrong way round', [[41, -73.6], [40.4, -74.3]]],
      ['a box over the antimeridian, written east to west', [[-45, 170], [-30, -170]]],
      ['a box over the antimeridian, written west to east', [[-45, -170], [-30, 170]]],
      ['the whole world', [[-90, -180], [90, 180]]],
      ['a box past the poles', [[-95, -200], [95, 200]]],
      ['a box of no width', [[40.4, -74], [41, -74]]],
      ['a box of no height', [[40, -74.3], [40, -73.6]]]
    ];
    const kbox = c => K.latLngBounds(c[0], c[1]);
    const lbox = c => L.latLngBounds(c[0], c[1]);
    BOXES.forEach(b => {
      const what = b[0], c = b[1];
      ask('box: ' + what, () => kbox(c), () => lbox(c));
      ask('box from a list: ' + what, () => K.latLngBounds(c), () => L.latLngBounds(c));
      ask('box from nothing, extended by: ' + what, () => K.latLngBounds().extend(c), () => L.latLngBounds().extend(c));
      ask('isValid: ' + what, () => kbox(c).isValid(), () => lbox(c).isValid());
      ask('getCenter: ' + what, () => kbox(c).getCenter(), () => lbox(c).getCenter());
      ask('toBBoxString: ' + what, () => kbox(c).toBBoxString(), () => lbox(c).toBBoxString());
      ask('edges: ' + what,
        () => [kbox(c).getWest(), kbox(c).getSouth(), kbox(c).getEast(), kbox(c).getNorth()],
        () => [lbox(c).getWest(), lbox(c).getSouth(), lbox(c).getEast(), lbox(c).getNorth()]);
      ask('corners: ' + what,
        () => [kbox(c).getSouthWest(), kbox(c).getSouthEast(), kbox(c).getNorthEast(), kbox(c).getNorthWest()],
        () => [lbox(c).getSouthWest(), lbox(c).getSouthEast(), lbox(c).getNorthEast(), lbox(c).getNorthWest()]);
      [0, 0.1, 1, -0.25].forEach(r => ask('pad(' + r + '): ' + what, () => kbox(c).pad(r), () => lbox(c).pad(r)));
      KIT_PLACES.forEach(p => {
        ask('contains the place ' + p + ': ' + what, () => kbox(c).contains(p), () => lbox(c).contains(p));
        ask('contains the place as an object ' + p + ': ' + what,
          () => kbox(c).contains({ lat: p[0], lng: p[1] }), () => lbox(c).contains({ lat: p[0], lng: p[1] }));
        ask('extended by the place ' + p + ': ' + what, () => kbox(c).extend(p), () => lbox(c).extend(p));
      });
      BOXES.forEach(b2 => {
        const what2 = b2[0], c2 = b2[1];
        ask('contains the box ' + what2 + ': ' + what, () => kbox(c).contains(kbox(c2)), () => lbox(c).contains(lbox(c2)));
        ask('intersects ' + what2 + ': ' + what, () => kbox(c).intersects(kbox(c2)), () => lbox(c).intersects(lbox(c2)));
        ask('overlaps ' + what2 + ': ' + what, () => kbox(c).overlaps(kbox(c2)), () => lbox(c).overlaps(lbox(c2)));
        ask('equals ' + what2 + ': ' + what, () => kbox(c).equals(kbox(c2)), () => lbox(c).equals(lbox(c2)));
        ask('extended by the box ' + what2 + ': ' + what, () => kbox(c).extend(kbox(c2)), () => lbox(c).extend(lbox(c2)));
      });
    });
    ask('a box with no corners is no box', () => K.latLngBounds().isValid(), () => L.latLngBounds().isValid());

    /* ---- a point in pixels */
    const POINTS = [[0, 0], [3, 4], [-3.5, 7.5], [1e6, -1e6], [0.5, -0.5], [-0.5, 0.5], [2.5, 3.5], [-2.5, -3.5]];
    const MADE = [
      ['two numbers', [12, -5]], ['two numbers, rounded', [12.6, -5.4, true]], ['an array', [[12, -5]]],
      ['an object', [{ x: 12, y: -5 }]], ['nothing', [null]], ['nothing at all', [undefined]]
    ];
    MADE.forEach(c => ask('point from ' + c[0], () => K.point.apply(null, c[1]), () => L.point.apply(null, c[1])));
    POINTS.forEach(a => {
      const kp = () => K.point(a[0], a[1]), lp = () => L.point(a[0], a[1]);
      ['round', 'floor', 'ceil', 'trunc', 'clone'].forEach(m => ask('point ' + a + '.' + m + '()', () => kp()[m](), () => lp()[m]()));
      ask('point ' + a + '.toString()', () => kp().toString(), () => lp().toString());
      [2, 0.5, -3, 0].forEach(n => {
        ask('point ' + a + '.multiplyBy(' + n + ')', () => kp().multiplyBy(n), () => lp().multiplyBy(n));
        ask('point ' + a + '.divideBy(' + n + ')', () => kp().divideBy(n), () => lp().divideBy(n));
      });
      POINTS.forEach(b => {
        ask('point ' + a + '.add(' + b + ')', () => kp().add(b), () => lp().add(b));
        ask('point ' + a + '.subtract(' + b + ')', () => kp().subtract(b), () => lp().subtract(b));
        ask('point ' + a + '.scaleBy(' + b + ')', () => kp().scaleBy(K.point(b)), () => lp().scaleBy(L.point(b)));
        ask('point ' + a + '.unscaleBy(' + b + ')', () => kp().unscaleBy(K.point(b)), () => lp().unscaleBy(L.point(b)));
        ask('point ' + a + '.distanceTo(' + b + ')', () => kp().distanceTo(b), () => lp().distanceTo(b));
        ask('point ' + a + '.equals(' + b + ')', () => kp().equals(b), () => lp().equals(b));
        ask('point ' + a + '.contains(' + b + ')', () => kp().contains(b), () => lp().contains(b));
      });
      // and reading a point never changes it
      ask('point ' + a + ' is left alone', () => { const p = kp(); p.add([1, 1]); p.round(); return p; },
        () => { const p = lp(); p.add([1, 1]); p.round(); return p; });
    });

    /* ---- the object model: what each object answers about itself
     * The library works a circle's box of ground, and the middle of a line or a shape, out through the map, so each
     * of its objects is put on the map, asked, and taken off again. These are the library's own objects and not the
     * app's (nothing is in MB.featureLayers, and the drawing plugin is told to leave them alone), so the open
     * project is not touched. The kit's are asked as they are: it needs no map. */
    const made = [];
    const onMap = l => { made.push(l); l.addTo(MB.map); return l; };
    const PLAIN = { pmIgnore: true, interactive: false };
    const PRECISIONS = [undefined, 0, 7, false];

    const RINGS = [
      ['a line of two points', [[0, 0], [0, 10]]],
      ['a line that bends', [[40.7, -74.1], [40.75, -74.0], [40.6, -73.9]]],
      ['a line a few meters long', [[40.7128, -74.006], [40.71281, -74.00601]]],
      ['a line over the antimeridian', [[-45, 170], [-45, -170]]],
      ['a line between the poles', [[89, 0], [-89, 10]]],
      ['a line of one point', [[10, 20]]],
      ['a line of two parts', [[[0, 0], [0, 10]], [[20, 20], [20, 30]]]]
    ];
    const SHAPES = [
      ['a square', [[0, 0], [0, 10], [10, 10], [10, 0]]],
      ['a city block', [[40.7, -74.1], [40.7, -74.0], [40.75, -74.0], [40.75, -74.1]]],
      ['a square a few meters across', [[40.7128, -74.006], [40.7128, -74.00599], [40.71281, -74.00599], [40.71281, -74.006]]],
      ['a shape with a hole', [[[0, 0], [0, 10], [10, 10], [10, 0]], [[2, 2], [2, 4], [4, 4], [4, 2]]]],
      ['two shapes in one', [[[[0, 0], [0, 1], [1, 1]]], [[[5, 5], [5, 6], [6, 6]]]]],
      ['a shape of three points', [[1, 2], [3, 4], [5, 2]]],
      ['a shape over the antimeridian', [[-45, 170], [-45, -170], [-30, -170], [-30, 170]]]
    ];
    const BOXED = [
      ['an ordinary box', [[40.4, -74.3], [41, -73.6]]],
      ['a box of no size', [[10, 20], [10, 20]]],
      ['a box over the antimeridian', [[-45, 170], [-30, -170]]],
      ['the whole world', [[-90, -180], [90, 180]]]
    ];

    RINGS.forEach(c => {
      const what = c[0], pts = c[1];
      const k = () => K.polyline(pts, PLAIN), l = () => onMap(L.polyline(pts, PLAIN));
      ask('line, its points: ' + what, () => k().getLatLngs(), () => l().getLatLngs());
      ask('line, its box: ' + what, () => k().getBounds(), () => l().getBounds());
      ask('line, its middle: ' + what, () => k().getCenter(), () => l().getCenter());
      ask('line, is it empty: ' + what, () => k().isEmpty(), () => l().isEmpty());
      PRECISIONS.forEach(p => ask('line, as GeoJSON to ' + p + ': ' + what, () => k().toGeoJSON(p), () => l().toGeoJSON(p)));
      // a point added, and the points replaced: the box has to follow both
      ask('line, a point added: ' + what,
        () => { const o = k(); o.addLatLng([1, 1]); return [o.getLatLngs(), o.getBounds()]; },
        () => { const o = l(); o.addLatLng([1, 1]); return [o.getLatLngs(), o.getBounds()]; });
      ask('line, its points replaced: ' + what,
        () => { const o = k(); o.setLatLngs([[5, 6], [7, 8]]); return [o.getLatLngs(), o.getBounds()]; },
        () => { const o = l(); o.setLatLngs([[5, 6], [7, 8]]); return [o.getLatLngs(), o.getBounds()]; });
    });

    SHAPES.forEach(c => {
      const what = c[0], pts = c[1];
      const k = () => K.polygon(pts, PLAIN), l = () => onMap(L.polygon(pts, PLAIN));
      ask('shape, its rings: ' + what, () => k().getLatLngs(), () => l().getLatLngs());
      ask('shape, its box: ' + what, () => k().getBounds(), () => l().getBounds());
      ask('shape, its middle: ' + what, () => k().getCenter(), () => l().getCenter());
      PRECISIONS.forEach(p => ask('shape, as GeoJSON to ' + p + ': ' + what, () => k().toGeoJSON(p), () => l().toGeoJSON(p)));
      ask('shape, a point added: ' + what,
        () => { const o = k(); o.addLatLng([1, 1]); return [o.getLatLngs(), o.getBounds()]; },
        () => { const o = l(); o.addLatLng([1, 1]); return [o.getLatLngs(), o.getBounds()]; });
    });

    BOXED.forEach(c => {
      const what = c[0], b = c[1];
      ask('rectangle, its corners: ' + what, () => K.rectangle(b, PLAIN).getLatLngs(), () => L.rectangle(b, PLAIN).getLatLngs());
      ask('rectangle, its box: ' + what, () => K.rectangle(b, PLAIN).getBounds(), () => L.rectangle(b, PLAIN).getBounds());
      ask('rectangle, set to another box: ' + what,
        () => { const o = K.rectangle([[0, 0], [1, 1]], PLAIN); o.setBounds(b); return [o.getLatLngs(), o.getBounds()]; },
        () => { const o = L.rectangle([[0, 0], [1, 1]], PLAIN); o.setBounds(b); return [o.getLatLngs(), o.getBounds()]; });
      ask('rectangle, as GeoJSON: ' + what, () => K.rectangle(b, PLAIN).toGeoJSON(7), () => L.rectangle(b, PLAIN).toGeoJSON(7));
      ask('an image on the ground, its box: ' + what,
        () => K.imageOverlay('x.png', b, PLAIN).getBounds(), () => L.imageOverlay('x.png', b, PLAIN).getBounds());
      ask('an image on the ground, its middle: ' + what,
        () => K.imageOverlay('x.png', b, PLAIN).getCenter(), () => L.imageOverlay('x.png', b, PLAIN).getCenter());
    });

    /* A circle's box of ground: the one answer of the model with a formula of its own behind it.
     *
     * The library works it out in pixels of the view, so the answer it gives depends on the zoom the map is at; the
     * kit has no view and works in pixels of the world at zoom 0. The two are the same place, and at the zooms a
     * person uses the map at they are the same float as well - which is what the table below asks, at a shallow
     * zoom, a middle one and a deep one, for every place and every radius down to a centimeter.
     *
     * CIRCLE_TOL is the margin those comparisons are allowed, and it is 1e-12 of a degree - a tenth of a
     * micrometer. It is not zero for one reason: a box at the world's western edge, longitude -180, where the kit's
     * pixel of zoom 0 is exactly 0 and the library's pixel of a deeper zoom is not, so the subtraction that gives
     * how far east and west the box reaches loses its last bits differently. Of the 2592 numbers this table
     * compares, 2552 are bit-equal; the 40 that are not are all that one longitude, and differ by at most 7e-14 of
     * a degree - a few nanometers on the ground. Everything else, at every zoom, is bit for bit. */
    const CIRCLE_TOL = 1e-12;
    const RADII = [0.01, 1, 100, 1000, 50000, 1000000];
    const CIRCLE_VIEWS = [3, 14, 19];
    const wasView = MB.map.getCenter(), wasZoom = MB.map.getZoom();
    CIRCLE_VIEWS.forEach(z => {
      MB.map.setView([20, 10], z, { animate: false });
      KIT_PLACES.forEach(p => RADII.forEach(r => {
        const where = 'a circle at ' + p + ' of ' + r + ' m, the map at zoom ' + z;
        ask(where + ': its box',
          () => K.circle(p, kit0(r)).getBounds(),
          () => onMap(L.circle(p, kit0(r))).getBounds(), CIRCLE_TOL);
        ask(where + ': its radius and place', () => {
          const o = K.circle(p, kit0(r)); return [o.getRadius(), o.getLatLng()];
        }, () => { const o = L.circle(p, kit0(r)); return [o.getRadius(), o.getLatLng()]; });
        ask(where + ': a radius set afterwards',
          () => { const o = K.circle(p, kit0(1)); o.setRadius(r); return [o.getRadius(), o.getBounds()]; },
          () => { const o = onMap(L.circle(p, kit0(1))); o.setRadius(r); return [o.getRadius(), o.getBounds()]; }, CIRCLE_TOL);
      }));
    });
    MB.map.setView(wasView, wasZoom, { animate: false });
    function kit0(radius) { return { radius, pmIgnore: true, interactive: false }; }

    // A marker and a dot: their place, and the dot's size in pixels (which no style may change by accident).
    KIT_PLACES.forEach(p => {
      ask('marker at ' + p, () => K.marker(p, PLAIN).getLatLng(), () => L.marker(p, PLAIN).getLatLng());
      ask('marker at ' + p + ', as GeoJSON', () => K.marker(p, PLAIN).toGeoJSON(), () => L.marker(p, PLAIN).toGeoJSON());
      ask('marker at ' + p + ', moved',
        () => { const o = K.marker([0, 0], PLAIN); o.setLatLng(p); return o.getLatLng(); },
        () => { const o = L.marker([0, 0], PLAIN); o.setLatLng(p); return o.getLatLng(); });
      ask('a dot at ' + p, () => {
        const o = K.circleMarker(p, { radius: 4, pmIgnore: true, interactive: false });
        o.setStyle({ color: '#123456' });
        return [o.getLatLng(), o.getRadius(), o.options.color, o.getBounds === undefined];
      }, () => {
        const o = L.circleMarker(p, { radius: 4, pmIgnore: true, interactive: false });
        o.setStyle({ color: '#123456' });
        return [o.getLatLng(), o.getRadius(), o.options.color, o.getBounds === undefined];
      });
    });

    // Groups: what they hold, and the box of everything in them.
    const groupOf = (make, lib) => {
      const g = make.featureGroup([], PLAIN);
      g.addLayer(make.polyline([[0, 0], [1, 1]], PLAIN));
      g.addLayer(make.marker([-2, -3], PLAIN));
      g.addLayer(make.circle([40, -74], { radius: 1000, pmIgnore: true, interactive: false }));
      g.addLayer(make.circleMarker([5, 5], { radius: 3, pmIgnore: true, interactive: false }));
      if (lib) onMap(g);
      return g;
    };
    ask('a group, how much is in it', () => groupOf(K).getLayers().length, () => groupOf(L, true).getLayers().length);
    ask('a group, its box', () => groupOf(K).getBounds(), () => groupOf(L, true).getBounds());
    ask('a group with nothing in it has no box',
      () => K.featureGroup([], PLAIN).getBounds().isValid(), () => L.featureGroup([], PLAIN).getBounds().isValid());
    ask('a group, what it still holds after one is taken out', () => {
      const g = groupOf(K), first = g.getLayers()[0];
      g.removeLayer(first);
      return [g.getLayers().length, g.hasLayer(first), g.getBounds()];
    }, () => {
      const g = groupOf(L, true), first = g.getLayers()[0];
      g.removeLayer(first);
      return [g.getLayers().length, g.hasLayer(first), g.getBounds()];
    });
    ask('a group, emptied', () => { const g = groupOf(K); g.clearLayers(); return g.getLayers().length; },
      () => { const g = groupOf(L, true); g.clearLayers(); return g.getLayers().length; });
    ask('a group, a style handed down', () => {
      const g = groupOf(K); g.setStyle({ color: '#abcdef' });
      return g.getLayers().map(l => l.options.color);
    }, () => {
      const g = groupOf(L, true); g.setStyle({ color: '#abcdef' });
      return g.getLayers().map(l => l.options.color);
    });

    // A file of GeoJSON, read the way the app's data layers and file imports read one.
    const GEOJSON = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'a dot' }, geometry: { type: 'Point', coordinates: [-74, 40, 120] } },
        { type: 'Feature', properties: { name: 'a line' }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1], [2, 0]] } },
        { type: 'Feature', properties: { name: 'a shape' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 5], [5, 5], [5, 0], [0, 0]]] } },
        { type: 'Feature', properties: { name: 'dots' }, geometry: { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] } },
        { type: 'Feature', properties: { name: 'lines' }, geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] } },
        { type: 'Feature', properties: { name: 'shapes' }, geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [0, 1], [1, 1], [0, 0]]], [[[5, 5], [5, 6], [6, 6], [5, 5]]]] } },
        { type: 'Feature', properties: { name: 'a mixture' }, geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }] } }
      ]
    };
    const readFile = (make, lib) => {
      const g = make.geoJSON(GEOJSON, {
        pane: 'mb-data', pmIgnore: true,
        style: f => ({ color: f.properties.name === 'a line' ? '#f00' : '#0f0', weight: 1 }),
        pointToLayer: (f, ll2) => make.circleMarker(ll2, { radius: 2, pmIgnore: true, interactive: false }),
        onEachFeature: (f, layer) => { layer.options.pmIgnore = true; layer.bindTooltip(String(f.properties.name)); }
      });
      if (lib) onMap(g);
      return g;
    };
    // what each object of the file came out as, by what it answers about itself
    const fileShape = g => g.getLayers().map(l => ({
      points: l.getLatLngs ? l.getLatLngs() : (l.getLatLng ? l.getLatLng() : (l.getLayers ? l.getLayers().length : null)),
      color: l.options.color,
      radius: l.getRadius ? l.getRadius() : null,
      name: l.feature && l.feature.properties && l.feature.properties.name
    }));
    ask('a file of GeoJSON, what it became', () => fileShape(readFile(K)), () => fileShape(readFile(L, true)));
    ask('a file of GeoJSON, its box', () => readFile(K).getBounds(), () => readFile(L, true).getBounds());
    PRECISIONS.forEach(p => ask('a file of GeoJSON, written back out to ' + p,
      () => readFile(K).toGeoJSON(p), () => readFile(L, true).toGeoJSON(p)));
    // Its style put back: both what the file's own style function paints again, and - the half a style function
    // cannot show - an option the file never sets, which putting the style back has to drop.
    const painted = g => g.getLayers().map(l => [l.options.color, l.options.dashArray, l.options.weight]);
    ask('a file of GeoJSON, restyled',
      () => { const g = readFile(K); g.setStyle({ color: '#00f', dashArray: '5,5' }); return painted(g); },
      () => { const g = readFile(L, true); g.setStyle({ color: '#00f', dashArray: '5,5' }); return painted(g); });
    ask('a file of GeoJSON, its style put back',
      () => { const g = readFile(K); g.setStyle({ color: '#00f', dashArray: '5,5' }); g.resetStyle(); return painted(g); },
      () => { const g = readFile(L, true); g.setStyle({ color: '#00f', dashArray: '5,5' }); g.resetStyle(); return painted(g); });
    ask('a file of GeoJSON, one object\'s style put back',
      () => { const g = readFile(K), l = g.getLayers()[1]; l.setStyle({ dashArray: '9,9' }); g.resetStyle(l); return painted(g); },
      () => { const g = readFile(L, true), l = g.getLayers()[1]; l.setStyle({ dashArray: '9,9' }); g.resetStyle(l); return painted(g); });
    ask('a file of GeoJSON, a bare geometry',
      () => K.geoJSON(GEOJSON.features[2].geometry, PLAIN).getBounds(),
      () => L.geoJSON(GEOJSON.features[2].geometry, PLAIN).getBounds());

    /* ---- a tip and a bubble: what the app takes back out of an object and writes into (js/features.js:1056-1079) */
    // Every option it answers to, its class's defaults included (they sit behind the ones it was given).
    const allOptions = o => { const out = {}; for (const k in o.options) out[k] = o.options[k]; return out; };
    const overlay = o => o && {
      content: o.getContent(), open: o.isOpen(), latlng: o.getLatLng() || null,
      source: o._source ? 'the object' : 'none', options: allOptions(o)
    };
    const TIP_OPTIONS = [
      ['nothing at all', undefined],
      ['a name tip', { sticky: true, className: 'mb-name-tip', direction: 'top', opacity: 0.95 }],
      ['a measurement label', { permanent: true, direction: 'center', className: 'mb-measure-result', interactive: false }],
      ['an offset', { permanent: true, direction: 'right', offset: [12, 0], className: 'mb-snap-tip', pane: 'mb-snap' }]
    ];
    TIP_OPTIONS.forEach(c => {
      const what = c[0], opts = c[1];
      ask('a tip bound with ' + what,
        () => overlay(K.marker([1, 2], PLAIN).bindTooltip('hi', opts).getTooltip()),
        () => overlay(L.marker([1, 2], PLAIN).bindTooltip('hi', opts).getTooltip()));
      ask('a bubble bound with ' + what,
        () => overlay(K.marker([1, 2], PLAIN).bindPopup('hi', opts).getPopup()),
        () => overlay(L.marker([1, 2], PLAIN).bindPopup('hi', opts).getPopup()));
      // the content set through the tip itself, which is what a measurement label update does
      ask('a tip bound with ' + what + ', its content set afterwards',
        () => { const m = K.marker([1, 2], PLAIN).bindTooltip('hi', opts); m.getTooltip().setContent('again'); return overlay(m.getTooltip()); },
        () => { const m = L.marker([1, 2], PLAIN).bindTooltip('hi', opts); m.getTooltip().setContent('again'); return overlay(m.getTooltip()); });
      // and bound again with no options of its own: the same tip, the same options, new words
      ask('a tip bound with ' + what + ', then bound again with only words',
        () => { const m = K.marker([1, 2], PLAIN).bindTooltip('hi', opts); const first = m.getTooltip(); m.bindTooltip('words'); return [m.getTooltip() === first, overlay(m.getTooltip())]; },
        () => { const m = L.marker([1, 2], PLAIN).bindTooltip('hi', opts); const first = m.getTooltip(); m.bindTooltip('words'); return [m.getTooltip() === first, overlay(m.getTooltip())]; });
    });
    ask('a tip is not open off the map',
      () => { const m = K.marker([1, 2], PLAIN).bindTooltip('hi'); m.openTooltip(); return [m.isTooltipOpen(), m.getTooltip().isOpen()]; },
      () => { const m = L.marker([1, 2], PLAIN).bindTooltip('hi'); m.openTooltip(); return [m.isTooltipOpen(), m.getTooltip().isOpen()]; });
    ask('a bubble is not open off the map',
      () => { const m = K.marker([1, 2], PLAIN).bindPopup('hi'); m.openPopup(); return [m.isPopupOpen(), m.getPopup().isOpen()]; },
      () => { const m = L.marker([1, 2], PLAIN).bindPopup('hi'); m.openPopup(); return [m.isPopupOpen(), m.getPopup().isOpen()]; });
    ask('an object with no tip at all is not asked whether its tip is open',
      () => K.marker([1, 2], PLAIN).isTooltipOpen(), () => L.marker([1, 2], PLAIN).isTooltipOpen());
    ask('an object with no bubble at all says its bubble is closed',
      () => K.marker([1, 2], PLAIN).isPopupOpen(), () => L.marker([1, 2], PLAIN).isPopupOpen());
    ask('a tip unbound is gone',
      () => { const m = K.marker([1, 2], PLAIN).bindTooltip('hi'); m.unbindTooltip(); return m.getTooltip(); },
      () => { const m = L.marker([1, 2], PLAIN).bindTooltip('hi'); m.unbindTooltip(); return m.getTooltip(); });
    ask('a tip made on its own, with a place and words of its own',
      () => overlay(K.tooltip({ className: 'x', direction: 'left' }).setLatLng([40, -74]).setContent('hello')),
      () => overlay(L.tooltip({ className: 'x', direction: 'left' }).setLatLng([40, -74]).setContent('hello')));
    ask('a bubble made on its own',
      () => overlay(K.popup({ className: 'mb-data-popup', maxWidth: 330, offset: [0, -8] }).setLatLng([40, -74]).setContent('hello')),
      () => overlay(L.popup({ className: 'mb-data-popup', maxWidth: 330, offset: [0, -8] }).setLatLng([40, -74]).setContent('hello')));
    ask('a bubble made from a place rather than from options',
      () => overlay(K.popup([10, 20], { className: 'x' })), () => overlay(L.popup([10, 20], { className: 'x' })));
    ask('words given as an option are its words',
      () => overlay(K.tooltip({ content: 'from the options' })), () => overlay(L.tooltip({ content: 'from the options' })));
    ask('a tip handed to an object whole takes the extra options and the object',
      () => { const m = K.marker([1, 2], PLAIN), t = K.tooltip({ direction: 'left' }); m.bindTooltip(t, { permanent: true }); return [m.getTooltip() === t, overlay(t)]; },
      () => { const m = L.marker([1, 2], PLAIN), t = L.tooltip({ direction: 'left' }); m.bindTooltip(t, { permanent: true }); return [m.getTooltip() === t, overlay(t)]; });

    /* ---- being in a group, which is not the same as being on a map */
    ask('an object taken off the map stays in its group',
      () => { const m = K.marker([1, 2], PLAIN), g = K.featureGroup([m], PLAIN); m.remove(); return [g.hasLayer(m), g.getLayers().length]; },
      () => { const m = L.marker([1, 2], PLAIN), g = L.featureGroup([m], PLAIN); m.remove(); return [g.hasLayer(m), g.getLayers().length]; });
    ask('an object in two groups, taken out of one',
      () => { const m = K.marker([1, 2], PLAIN), g1 = K.featureGroup([m], PLAIN), g2 = K.featureGroup([m], PLAIN); g2.removeLayer(m); return [g1.hasLayer(m), g2.hasLayer(m)]; },
      () => { const m = L.marker([1, 2], PLAIN), g1 = L.featureGroup([m], PLAIN), g2 = L.featureGroup([m], PLAIN); g2.removeLayer(m); return [g1.hasLayer(m), g2.hasLayer(m)]; });
    ask('a group asked by one of its own numbers',
      () => { const m = K.marker([1, 2], PLAIN), g = K.featureGroup([m], PLAIN); const id = g.getLayerId(m); return [g.hasLayer(id), g.getLayer(id) === m, g.hasLayer(id + 1000)]; },
      () => { const m = L.marker([1, 2], PLAIN), g = L.featureGroup([m], PLAIN); const id = g.getLayerId(m); return [g.hasLayer(id), g.getLayer(id) === m, g.hasLayer(id + 1000)]; });
    ask('the same object put into a group twice',
      () => { const m = K.marker([1, 2], PLAIN), g = K.featureGroup([], PLAIN); let said = 0; g.on('layeradd', () => said++); g.addLayer(m); g.addLayer(m); return [g.getLayers().length, said]; },
      () => { const m = L.marker([1, 2], PLAIN), g = L.featureGroup([], PLAIN); let said = 0; g.on('layeradd', () => said++); g.addLayer(m); g.addLayer(m); return [g.getLayers().length, said]; });
    ask('what the same method on everything in a group is handed',
      () => { const g = K.layerGroup([K.marker([1, 2], PLAIN), K.marker([3, 4], PLAIN)], PLAIN); const n = []; g.eachLayer(function () { n.push(arguments.length); }); return n; },
      () => { const g = L.layerGroup([L.marker([1, 2], PLAIN), L.marker([3, 4], PLAIN)], PLAIN); const n = []; g.eachLayer(function () { n.push(arguments.length); }); return n; });

    /* ---- a shape with nothing in it, and one written with a part that is a plain ring */
    [['nothing', []], ['one empty ring', [[]]], ['an empty ring and a real one', [[], [[0, 0], [0, 1], [1, 1]]]],
      ['a plain ring', [[1, 2], [3, 4], [5, 2]]], ['a ring in a list', [[[1, 2], [3, 4], [5, 2]]]]].forEach(c => {
      ask('is a shape of ' + c[0] + ' empty', () => K.polygon(c[1], PLAIN).isEmpty(), () => L.polygon(c[1], PLAIN).isEmpty());
      ask('is a line of ' + c[0] + ' empty', () => K.polyline(c[1], PLAIN).isEmpty(), () => L.polyline(c[1], PLAIN).isEmpty());
    });
    [['a part nested and a part not', [[[[0, 0], [0, 1], [1, 1]]], [[5, 5], [5, 6], [6, 6]]]],
      ['a shape with no area', [[10, 20], [10, 20], [10, 20]]],
      ['a shape of points on one line', [[0, 0], [0, 5], [0, 10]]]].forEach(c => {
      ask('shape, as GeoJSON: ' + c[0], () => K.polygon(c[1], PLAIN).toGeoJSON(false), () => L.polygon(c[1], PLAIN).toGeoJSON(false));
      ask('shape, its middle: ' + c[0], () => K.polygon(c[1], PLAIN).getCenter(), () => onMap(L.polygon(c[1], PLAIN)).getCenter());
      ask('shape, its rings: ' + c[0], () => K.polygon(c[1], PLAIN).getLatLngs(), () => L.polygon(c[1], PLAIN).getLatLngs());
    });
    // a ring closed to within the margin the library calls one place
    [1e-10, 5e-10, 1e-9, 1e-8, 1e-7].forEach(d => ask('a ring closed to within ' + d + ' of a degree',
      () => K.polygon([[1, 2], [3, 4], [5, 2], [1 + d, 2 - d]], PLAIN).getLatLngs(),
      () => L.polygon([[1, 2], [3, 4], [5, 2], [1 + d, 2 - d]], PLAIN).getLatLngs()));

    /* ---- what a marker and an icon start with */
    ask('a marker\'s own defaults', () => {
      const o = K.marker([1, 2]);
      return [o.options.pane, o.options.shadowPane, o.options.keyboard, o.options.alt, o.options.bubblingMouseEvents, o.options.zIndexOffset];
    }, () => {
      const o = L.marker([1, 2]);
      return [o.options.pane, o.options.shadowPane, o.options.keyboard, o.options.alt, o.options.bubblingMouseEvents, o.options.zIndexOffset];
    });
    const iconOptions = i => ({
      iconSize: i.options.iconSize, iconAnchor: i.options.iconAnchor, popupAnchor: i.options.popupAnchor,
      tooltipAnchor: i.options.tooltipAnchor, crossOrigin: i.options.crossOrigin, className: i.options.className,
      html: i.options.html, iconUrl: i.options.iconUrl, shadowSize: i.options.shadowSize
    });
    ask('the icon a marker has when it was given none', () => iconOptions(K.marker([1, 2]).getIcon()), () => iconOptions(L.marker([1, 2]).getIcon()));
    [['nothing', undefined], ['markup', { html: '<b>x</b>' }], ['a size of its own', { className: 'mb-ac', iconSize: [20, 20], iconAnchor: [10, 10] }],
      ['no size at all', { className: 'mb-place', iconSize: null }]].forEach(c => {
      ask('an icon of markup made with ' + c[0], () => iconOptions(K.divIcon(c[1])), () => iconOptions(L.divIcon(c[1])));
    });

    /* ---- the helpers the app asks for by the library's own name */
    [['{z}/{x}/{y}.png', { z: 3, x: 1, y: 2 }],
      ['https://{s}.tile.example.com/{z}/{x}/{y}{r}.png', { s: 'b', z: 3, x: 1, y: 2, r: '@2x' }],
      ['{a-b}/{c_d}', { 'a-b': 1, c_d: 2 }], ['{two words}', { 'two words': 'yes' }], ['{ z}', { z: 9 }],
      ['{z }', { z: 9 }], ['a{r}b{z}', { r: '', z: 0 }], ['nothing at all', {}], ['{z}/{x}', { z: 1 }],
      ['{s}/{z}', { s: d => 'sub' + d.z, z: 4 }]].forEach(c => {
      ask('an address from ' + c[0], () => K.Util.template(c[0], c[1]), () => L.Util.template(c[0], c[1]));
    });
    KIT_PLACES.forEach(p => {
      ask('the projection by name at ' + p, () => K.Projection.SphericalMercator.project(K.latLng(p)), () => L.Projection.SphericalMercator.project(L.latLng(p)));
      const m = L.Projection.SphericalMercator.project(L.latLng(p));
      ask('and back at ' + p, () => K.Projection.SphericalMercator.unproject(K.point(m.x, m.y)), () => L.Projection.SphericalMercator.unproject(L.point(m.x, m.y)));
    });
    ask('an object\'s own number is the same number twice',
      () => { const o = {}; return [K.stamp(o) === K.stamp(o), typeof K.stamp(o)]; },
      () => { const o = {}; return [L.stamp(o) === L.stamp(o), typeof L.stamp(o)]; });
    ask('one set of values over another',
      () => K.extend({ a: 1, b: 2 }, { b: 3, c: 4 }), () => L.extend({ a: 1, b: 2 }, { b: 3, c: 4 }));

    /* ---- thinning a line: what a piece of ink is saved as (js/ink.js). Thousands of lines, random and by hand,
     * at the tolerances the app uses and a spread around them. Every point of every answer, bit for bit. */
    const LINES = [];
    LINES.push([], [[0, 0]], [[0, 0], [0, 0]], [[0, 0], [0, 0], [0, 0], [3, 0]],
      [[0, 0], [5, 1], [10, 0]], [[0, 0], [5, 1.01], [10, 0]], [[0, 0], [10, 0], [0, 0]],
      [[0, 0], [0.5, 0], [1, 0], [1.5, 0], [2, 0]], [[-1e6, -1e6], [0, 0], [1e6, 1e6]],
      [[0, 0], [0.0001, 0.0001], [0.0002, 0]], [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
      // the two ties, which decide saved ink on a pixel grid: two middle points the same distance from the chord,
      // and a point exactly the tolerance from the last one kept (at the tolerance 2.5 below)
      [[0, 0], [5, 3], [10, 3], [15, 0]],
      [[-6, -0.5], [3, 6], [3, -1], [-6, -5.5], [3, 2.5], [3, 5], [-6, -4]],
      [[-6, -0.5], [3, 6], [3, -1], [-6, -5.5], [3, 2.49], [3, 5], [-6, -4]]);
    for (let i = 0; i <= 40; i++) LINES.push([[0, 0], [i / 4, 1], [10, 0]]); // the middle point sweeping past the tolerance
    // and a few thousand random ones, from a seed so that every run asks the same questions
    let seed = 20261223;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let n = 0; n < 220; n++) {
      const pts = [], len = 2 + Math.floor(rnd() * 24), spread = [1, 10, 400, 4000][n % 4];
      for (let i = 0; i < len; i++) pts.push([(rnd() - 0.5) * spread, (rnd() - 0.5) * spread]);
      LINES.push(pts);
    }
    const TOLERANCES = [0, 0.6, 1, 1.5, 2.5, 3, 25];
    LINES.forEach((pts, i) => TOLERANCES.forEach(t => {
      ask('a line thinned to ' + t + ' px (line ' + i + ', ' + pts.length + ' points)',
        () => K.LineUtil.simplify(pts.map(p => K.point(p[0], p[1])), t),
        () => L.LineUtil.simplify(pts.map(p => L.point(p[0], p[1])), t));
    }));

    /* ---- a tip and a bubble following their object, on a map
     * The library needs a real map for these, and the kit has none - so the kit is given one written from the
     * contract at the top of js/mapkit/model.js and nothing else, and the library gets the app's own map. That is
     * the point: the two must behave the same, and the map the facade brings has the same contract to keep. */
    function contractMap() {
      const map = new (K.Evented.extend({}))();
      map._layers = {};
      map.addLayer = function (layer) {
        if (!layer._layerAdd) throw new Error('The provided object is not a Layer.');
        const id = K.stamp(layer);
        if (map._layers[id]) return map;
        map._layers[id] = layer;
        layer._mapToAdd = map;
        if (layer.beforeAdd) layer.beforeAdd(map);
        layer._layerAdd({ target: map });
        return map;
      };
      map.removeLayer = function (layer) {
        const id = K.stamp(layer);
        if (!map._layers[id]) return map;
        layer.onRemove(map);
        delete map._layers[id];
        map.fire('layerremove', { layer });
        layer.fire('remove');
        layer._map = layer._mapToAdd = null;
        return map;
      };
      map.hasLayer = layer => K.stamp(layer) in map._layers;
      map.getPane = name => name;
      return map;
    }
    // The app's own map for the library's objects, cleaned of them again afterwards; a contract map for the kit's.
    const mapFor = M => {
      if (M === K) return contractMap();
      MB.map._popup = null;
      return MB.map;
    };
    const onBoth = (what, fn) => ask(what, () => fn(K, mapFor(K)), () => {
      const before = made.length;
      const answer = fn(L, mapFor(L));
      for (let i = before; i < made.length; i++) { try { MB.map.removeLayer(made[i]); } catch (e) { /* ignore */ } }
      return answer;
    });
    // (the library's objects are put on the app's own map, so they are written down to be taken off again)
    const put = (M, map, l) => { if (M !== K) made.push(l); l.addTo(map); return l; };

    onBoth('a permanent tip bound off the map opens when its object goes on', (M, map) => {
      const l = M.polyline([[0, 0], [0, 10]], PLAIN);
      l.bindTooltip('1 km', { permanent: true });
      const before = l.isTooltipOpen();
      put(M, map, l);
      return [before, l.isTooltipOpen(), map.hasLayer(l.getTooltip()), l.getTooltip().getLatLng()];
    });
    onBoth('a tip that is not permanent waits to be hovered', (M, map) => {
      const m = M.marker([1, 2], PLAIN).bindTooltip('name');
      put(M, map, m);
      return m.isTooltipOpen();
    });
    onBoth('a permanent tip opens when the group holding its object is shown, and closes when it is hidden', (M, map) => {
      const l = M.polyline([[0, 0], [0, 10]], PLAIN), g = M.featureGroup([l], PLAIN);
      l.bindTooltip('1 km', { permanent: true });
      const before = l.isTooltipOpen();
      put(M, map, g);
      const shown = l.isTooltipOpen();
      map.removeLayer(g);
      const hidden = [l.isTooltipOpen(), map.hasLayer(l.getTooltip())];
      g.addTo(map);
      return [before, shown, hidden, l.isTooltipOpen()];
    });
    onBoth('an open tip closes when its object is taken off the map', (M, map) => {
      const l = M.polyline([[0, 0], [0, 10]], PLAIN);
      put(M, map, l);
      l.bindTooltip('1 km', { permanent: true });
      const tt = l.getTooltip(), said = [];
      map.on('tooltipclose', e => said.push('map ' + (e.tooltip === tt)));
      l.on('tooltipclose', e => said.push('object ' + (e.tooltip === tt)));
      const open = l.isTooltipOpen();
      map.removeLayer(l);
      const after = [l.isTooltipOpen(), map.hasLayer(tt), l.getTooltip() === tt];
      const heard = said.slice();          // (before anything else can add to it: the clean-up below removes it again)
      map.off('tooltipclose');
      l.off('tooltipclose');
      l.addTo(map);
      return [open, after, heard, l.isTooltipOpen()];
    });
    onBoth('a tip and a bubble follow the marker they belong to', (M, map) => {
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      m.bindTooltip('x', { permanent: true });
      m.bindPopup('p', { autoPan: false });
      m.openPopup();
      m.setLatLng([5, 6]);
      return [m.isTooltipOpen(), m.getTooltip().getLatLng(), m.isPopupOpen(), m.getPopup().getLatLng()];
    });
    onBoth('an open bubble closes when its object is taken off the map', (M, map) => {
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      m.bindPopup('p', { autoPan: false }).openPopup();
      const p = m.getPopup(), said = [];
      map.on('popupopen popupclose', e => said.push('map ' + e.type));
      m.on('popupopen popupclose', e => said.push('object ' + e.type));
      const open = m.isPopupOpen();
      map.removeLayer(m);
      const after = [m.isPopupOpen(), map.hasLayer(p)];
      const closed = said.slice();         // (before anything else can add to it: the clean-up below removes it again)
      m.addTo(map);
      m.openPopup();
      const opened = said.slice(closed.length);
      map.off('popupopen popupclose');
      m.off('popupopen popupclose');
      return [open, after, closed, opened];
    });
    onBoth('the handlers a tip puts on its object are taken off again when it is unbound', (M, map) => {
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      m.bindTooltip('x', { permanent: true });
      m.unbindTooltip();
      const after = m.getTooltip();
      m.setLatLng([3, 4]);
      m.bindTooltip('y', { permanent: true });
      m.setLatLng([9, 9]);
      return [after, m.isTooltipOpen(), m.getTooltip().getLatLng()];
    });
    onBoth('unbinding a bubble leaves an open one where it is', (M, map) => {
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      m.bindPopup('p', { autoPan: false }).openPopup();
      const p = m.getPopup();
      m.unbindPopup();
      const a = [m.getPopup(), p.isOpen(), map.hasLayer(p), m.isPopupOpen()];
      m.bindTooltip('t', { permanent: true });
      const t = m.getTooltip();
      m.unbindTooltip();
      return [a, t.isOpen(), map.hasLayer(t)];
    });
    ['layerGroup', 'featureGroup'].forEach(G => onBoth('a tip of a ' + G, (M, map) => {
      const a = M.marker([1, 2], PLAIN), b = M.marker([3, 4], PLAIN);
      const g = M[G]([a, b], PLAIN);
      g.bindTooltip('g');
      const before = (() => { try { g.openTooltip(); return g.isTooltipOpen(); } catch (e) { return 'throws'; } })();
      put(M, map, g);
      const after = (() => {
        try { g.openTooltip(); return [g.isTooltipOpen(), g.getTooltip().getLatLng(), g.getTooltip()._source === a]; }
        catch (e) { return 'throws'; }
      })();
      return [before, after];
    }));
    onBoth('where a bubble and a tip open, by the kind of object', (M, map) => {
      const kinds = [M.polyline([[0, 0], [0, 10]], PLAIN), M.circleMarker([3, 4], PLAIN),
        M.imageOverlay('x.png', [[0, 0], [2, 2]], PLAIN), M.rectangle([[0, 0], [2, 2]], PLAIN)];
      return kinds.map(l => {
        put(M, map, l);
        l.bindPopup('p', { autoPan: false }).openPopup();
        const where = l.getPopup().getLatLng();
        l.openPopup([9, 9]);
        return [where, l.getPopup().getLatLng(), l.isPopupOpen()];
      });
    });
    onBoth('what opening and closing answer with, and what opening sets', (M, map) => {
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      m.bindTooltip('x');
      const t = m.getTooltip();
      m.openTooltip();
      const closed = m.closeTooltip();
      return [closed === t, m.openTooltip() === m, t._source === m, t.isOpen(),
        (map.removeLayer(t), [t.isOpen(), m.isTooltipOpen()])];
    });
    onBoth('a layer the map has not drawn yet, and one taken off before it was', (M, map) => {
      // (the app's map is always ready, so both sides here are the ready case; what this pins is that nothing of the
      // kit's reaches for a map it has not been given)
      const m = M.marker([1, 2], PLAIN);
      put(M, map, m);
      const a = [m._map === map, m._mapToAdd === map];
      m.remove();
      return [a, map.hasLayer(m), m._map, m._mapToAdd];
    });
    onBoth('anything that is not a layer is not taken', (M, map) => {
      try { map.addLayer({ hello: 1 }); return 'taken'; } catch (e) { return 'throws'; }
    });

    made.forEach(l => { try { MB.map.removeLayer(l); } catch (e) { /* nothing of the project is in here */ } });

    return out;
  }
})(window.MB);
