/* GenGIS - read-only helpers for the end-to-end tests (tests/e2e). Nothing in the app calls them.
 * They answer, in the map library's own terms, the questions a test asks about an object ("is it displayed?",
 * "where would a click pick it?", "where are its vertices on screen?"), so that no spec has to name the library.
 * When the map library changes, only these bodies change: the specs stay as they are. */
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
  // What an element covers, in pixels relative to #map.
  function elBox(el) {
    const r = el.getBoundingClientRect(), m = MB.map.getContainer().getBoundingClientRect();
    return { x: r.left - m.left + r.width / 2, y: r.top - m.top + r.height / 2 };
  }

  MB.test = {
    engine: 'leaflet',

    // Start-up has settled and this tab owns the open project: nothing the tests do can be undone by a load.
    ready() { return !!(MB.map && MB.projects && MB.projects.ready && MB.projects.owns()); },

    // The object is displayed (its own eye, its layer's and any zoom rule allowing it).
    onMap(id) { const l = at(id); return !!(l && MB.map.hasLayer(l)); },

    toPoint(lat, lng) { return cp(L.latLng(lat, lng)); },
    toLatLng(x, y) { const ll = MB.map.containerPointToLatLng(L.point(x, y)); return { lat: ll.lat, lng: ll.lng }; },

    // Every vertex of an object, in pixels relative to #map; one point for a point object.
    vertices(id) {
      const l = at(id);
      if (!l) return [];
      if (l.getLatLngs) return flatten(l.getLatLngs(), []).map(cp);
      if (l.getLatLng) return [cp(l.getLatLng())];
      return [cp(MB.svgCenter(l))];
    },

    // The middle of the object, in pixels relative to #map.
    center(id) { const l = at(id), c = l && MB.featureCenter(l); return c ? cp(c) : null; },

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

    // The text selected with the caret in its box, as a click into it leaves things.
    focusText(id) {
      const l = at(id);
      if (!l) return false;
      MB.selectFeature(l);
      try { l.pm.focus(); } catch (e) { return false; }
      return true;
    },

    // How many draw-tool cursor markers follow the pointer (one while a tool is armed, none otherwise).
    drawCursors() { return MB.map.getContainer().querySelectorAll('.cursor-marker').length; },

    // The URLs the base map uses for grid tile x, y at the zoom the map is at now (a blended source: one per
    // sublayer that covers this zoom).
    tileUrls(x, y) {
      const base = MB.baseLayer;
      if (!base) return [];
      const z = MB.map.getZoom();
      if (MB.BlendedTileLayer && base instanceof MB.BlendedTileLayer) {
        return base._subs.filter(s => z >= s.minZoom && z <= s.maxZoom).map(s => base.subUrl(s, x, y, z));
      }
      return [base.getTileUrl({ x, y, z })];
    }
  };
})(window.MB);
