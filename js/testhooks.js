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
    elevationIdle() { return MB.elevation.idle(); }
  };
})(window.MB);
