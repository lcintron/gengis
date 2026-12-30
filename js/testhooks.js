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
    if (t === 'text') return (l.textBox && l.textBox.area) || null;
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
  // One label or icon, as a test reads it: what it says, what the stylesheet styles it by, where it is, and which
  // of the two ways the map draws it.
  function labelOf(marker) {
    const drawn = MB.map.drawnMarker(marker);
    if (!drawn) return null;
    const io = marker.options.icon.options;
    const text = String(io.html || '').replace(/<[^>]*>/g, '').trim();
    const ll = marker.getLatLng();
    return {
      text, classes: (io.className || '') + (marker._extraClass ? ' ' + marker._extraClass : ''),
      at: cp(ll), ll: { lat: ll.lat, lng: ll.lng }, box: drawn.box, shown: drawn.shown, by: drawn.by
    };
  }

  MB.test = {
    engine: 'maplibre',

    // The app is ready for a test to act on it: start-up has settled, the map's own style is up (the engine loads it
    // before it draws anything), this tab owns the open project (so nothing it does can be undone by a load), and
    // the splash no longer takes the pointer events meant for the map.
    ready() {
      const splash = document.getElementById('splash');
      if (splash && !splash.classList.contains('hide')) return false;
      if (!MB.map || !MB.map.styleReady() || !MB.map.baseMapOnMap()) return false;
      return !!(MB.projects && MB.projects.ready && MB.projects.owns());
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
    aircraft() {
      // Only the ones really on screen: an icon the map has hidden for being outside the view is in the page but
      // is not drawn (js/mapkit/html.js).
      const els = MB.map.getContainer().querySelectorAll('.mb-ac');
      let n = 0;
      els.forEach(el => { if (el.style.visibility !== 'hidden') n++; });
      return n;
    },

    // Where the map is looking, and putting it somewhere exactly (no animation: the view is there when this returns).
    // The zoom is the app's own zoom number - the one project files, zoom rules and the status line use, where a whole
    // level is a whole level of tiles - so specs never carry a number of any engine's own: a later body translates it.
    view() { const c = MB.map.getCenter(); return { lat: c.lat, lng: c.lng, zoom: MB.map.getZoom() }; },
    setView(lat, lng, zoom) { MB.map.setView([lat, lng], zoom, { animate: false }); },
    // Whether the map is still on its way somewhere (a zoom animation, the glide a drag leaves behind). A zoom asked
    // for in this frame only starts on the next one, so a test waits a frame or two before reading this.
    moving() { return MB.map.isMoving(); },

    // Where the camera is looking from, and turning or tilting it exactly (no animation, like setView above).
    camera() { const c = MB.map.camera(); return { bearing: Math.round(c.bearing * 10) / 10, pitch: Math.round(c.pitch * 10) / 10 }; },
    setCamera(bearing, pitch) { MB.map.setCamera({ bearing, pitch }); },
    /* How the engine ends each step of a movement (js/mapkit/map.js, leaveOutTheLift). Asked the first time, it starts
     * watching; asked again, it says what the steps since then were: how many, how many copies of the camera they made,
     * and in how many of those made without a copy the engine's own way would have changed anything about the camera. */
    cameraSteps() {
      const gl = MB.map.engine(), was = gl._mbSteps;
      const seen = gl._mbSteps = { steps: 0, copies: 0, changed: 0 };
      if (was) return was;
      const camera = Object.getPrototypeOf(gl.transform), clone = camera.clone;
      let inStep = false;
      camera.clone = function () { if (inStep) gl._mbSteps.copies++; return clone.apply(this, arguments); };
      const all = () => {
        const t = gl.transform, out = [];
        for (const k of ['center', 'zoom', 'tileZoom', 'scale', 'bearing', 'pitch', 'roll', 'fov', 'elevation', 'padding', 'width', 'height',
          'nearZ', 'farZ', 'autoCalculateNearFarZ', 'unmodified', 'renderWorldCopies', 'cameraToCenterDistance', 'cameraPosition',
          'projectionMatrix', 'modelViewProjectionMatrix', 'inverseProjectionMatrix', 'mercatorMatrix']) {
          const v = t[k];
          out.push([k, v && v.length ? Array.from(v) : v]);
        }
        return JSON.stringify(out);
      };
      const step = gl._applyUpdatedTransform, engines = Object.getPrototypeOf(gl)._applyUpdatedTransform;
      gl._applyUpdatedTransform = function (t) {
        const now = gl._mbSteps, copies = now.copies;
        now.steps++;
        inStep = true;
        try { step.call(this, t); } finally { inStep = false; }
        if (now.copies !== copies) return;
        const left = all();
        engines.call(this, t);
        if (all() !== left) now.changed++;
      };
      return seen;
    },
    // 3D terrain, on or off, straight in the engine: ground with no heights in it, for the one question whether its
    // camera steps are then the engine's own.
    engineTerrain(on) {
      const gl = MB.map.engine();
      if (on && !gl.getSource('mb-test-ground')) gl.addSource('mb-test-ground', { type: 'raster-dem', tiles: ['data:,{z}/{x}/{y}'], tileSize: 256 });
      gl.setTerrain(on ? { source: 'mb-test-ground' } : null);
      return !!gl.terrain;
    },
    // Whether the press that is ending turned or tilted the map, which is what tells a right-drag that turned it
    // from a right-click that must open a menu.
    cameraDragged() { return MB.map.cameraDragged(); },
    // The bearing as the page reads it: the one variable everything drawn on the page that lies on the ground turns
    // back by (.mb-ground-angle in css/app.css).
    shownBearing() { return MB.map.getContainer().style.getPropertyValue('--mb-bearing'); },
    // A pixel of the screen on both of the camera work's systems: the ground under it drawn back onto the screen,
    // and onto the plane of the ground (the screen with the tilt taken out). Flat the two are the same pixel at any
    // bearing; tilted only the screen one moves.
    planeAndScreen(x, y) {
      const ll = MB.map.fromScreen([x, y]);
      const a = MB.map.toPlane(ll), b = MB.map.toScreen(ll);
      return { plane: { x: a.x, y: a.y }, screen: { x: b.x, y: b.y } };
    },

    // How large the map holds itself to be, in pixels. Only the map knows: told nothing of a resize (the side panel
    // opening, a phone turned sideways) it goes on drawing for the size it had, while its element is another one.
    size() { const s = MB.map.getSize(); return { x: s.x, y: s.y }; },

    toPoint(lat, lng) { return cp(MB.kit.latLng(lat, lng)); },
    toLatLng(x, y) { const ll = MB.map.containerPointToLatLng(MB.kit.point(x, y)); return { lat: ll.lat, lng: ll.lng }; },

    // Every vertex of an object, in pixels relative to #map; one point for a point object.
    vertices(id) { return latlngs(id).map(cp); },
    // The same points on the ground: what the app's own geometry helpers (MB.rectRing, MB.isRectRing) read. Every
    // ring and part comes back as one flat list, which is a rectangle's or a simple shape's corners; a shape with a
    // hole comes back as its outline and its hole together.
    ring(id) { return latlngs(id).map(p => ({ lat: p.lat, lng: p.lng })); },

    // The middle of the object, in pixels relative to #map.
    center(id) { const l = at(id), c = l && MB.featureCenter(l); return c ? cp(c) : null; },

    // Where the object's drawing really is on screen, read off the element the map placed and the pane it is in,
    // which is what takes a pan (null: nothing is drawn there - it is off the map, hidden, or too far outside the
    // view to be worth drawing).
    drawnAt(id) {
      const l = at(id), el = l && l.getElement && l.getElement();
      if (!el || !el.isConnected || el.style.visibility === 'hidden') return null;
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      const pane = new DOMMatrixReadOnly(getComputedStyle(el.parentNode).transform);
      return { x: m.e + pane.e, y: m.f + pane.f };
    },
    // Where the engine itself puts a place, which is where it draws the ground. Any difference between this and
    // drawnAt for the same place is drift against the base map: what the eye sees as jitter while the map moves.
    enginePoint(lat, lng) { const p = MB.map.engine().project([lng, lat]); return { x: p.x, y: p.y }; },

    // The place names the map has drawn: each with its name, whether it is really on screen, and the pixel of its
    // place. They belong to no project, so nothing else can see them.
    placeNames() { return MB.test.overlayLabels('places').map(l => ({ name: l.text, shown: l.shown, at: l.at, by: l.by })); },

    /* The labels and icons of the panes that are drawn under the user's own objects. Each says what it reads, the
     * classes the stylesheet styles it by, where its place is, the box it covers, whether anything of it is on
     * screen, and which of the two ways it is drawn ('engine' or 'html'). Asked here and not by a selector,
     * because what the engine draws is not an element of the page at all. */
    overlayLabels(kind) {
      const groups = {
        grid: [MB.grids && MB.grids.group, MB.mgrs && MB.mgrs.group],
        declination: [MB.declination && MB.declination.group],
        places: null
      };
      let markers = [];
      if (kind === 'places') markers = MB.places && MB.places.markers ? Array.from(MB.places.markers.values()) : [];
      else {
        for (const g of (groups[kind] || [])) {
          if (g && MB.map.hasLayer(g)) g.eachLayer(l => { if (l.getLatLng && l.options.icon) markers.push(l); });
        }
      }
      return markers.map(labelOf).filter(Boolean);
    },

    /* The lines a grid handed the map: how many parts there are, and how many of them are a part the map was
     * already given. The map draws every copy of the world itself, so a part sent twice is a line drawn over
     * itself - darker than it should be, and twice the work. */
    overlayLineParts(kind) {
      const group = kind === 'mgrs' ? (MB.mgrs && MB.mgrs.group) : (MB.grids && MB.grids.group);
      const seen = new Set();
      let parts = 0, repeats = 0;
      if (group && MB.map.hasLayer(group)) {
        group.eachLayer(l => {
          if (!l.getLatLngs) return;
          for (const run of l.getLatLngs()) {
            const key = run.map(p => p.lat.toFixed(4) + ',' + p.lng.toFixed(4)).join(' ');
            parts++;
            if (seen.has(key)) repeats++; else seen.add(key);
          }
        });
      }
      return { parts, repeats };
    },

    /* The same label drawn both ways at once, for a case to compare: one marker in a pane the map draws itself
     * (a picture of the element, js/mapkit/picture.js) and one in a pane the page draws as an element. The two
     * are the same markup under the same stylesheet, so what they look like must match, half-transparent ink and
     * shadows and all. Returns where each of them is; asked with no kind, what the two up now are drawn as. */
    labelTwice(kind, a, b) {
      const drawnAs = () => (MB.test._twice || []).map(m => MB.map.drawnMarker(m));
      if (!kind) return drawnAs();
      const text = kind === 'text', empty = kind === 'empty';
      // A grid label's class, so the test label carries the shadows the stylesheet gives those, and a color and a
      // size of its own: ink laid down more than once (once per shadow) comes out too solid, which solid white
      // text at eleven pixels could hardly show.
      const className = text ? 'mb-grid-label mb-grid-v' : 'mb-data-icon';
      const html = text ? '<span style="color: rgba(255,255,255,.55); font-size: 22px">8888</span>'
        : '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="10" ry="6.5" fill="rgba(255,255,255,.92)" stroke="#ef6c00" stroke-width="2.3"/><rect x="7.5" y="9.3" width="9" height="5.4" rx="1" fill="none" stroke="#ef6c00" stroke-width="1.6"/></svg>'
          // A drawing the page shows and no picture can be made of: a name from a prefix nobody declared is nothing
          // to a page, and an error in a picture's own file.
          .replace('<svg', kind === 'undrawable' ? '<svg nobody:said="this"' : '<svg');
      const icon = () => (empty
        ? MB.kit.divIcon({ className: 'mb-place', iconSize: null, html: '<span></span>' })   // nothing to draw: the kit must give up on it
        : text
          ? MB.kit.divIcon({ className, iconSize: null, html })
          : MB.kit.divIcon({ className, html, iconSize: [22, 22], iconAnchor: [11, 11] }));
      if (!MB.map.getPane('mb-places')) MB.map.createPane('mb-places').style.zIndex = 365;
      const put = (pane, at) => MB.kit.marker(MB.map.containerPointToLatLng(MB.kit.point(at.x, at.y)),
        { pane, icon: icon(), interactive: false, keyboard: false }).addTo(MB.map);
      MB.test._twice = (MB.test._twice || []);
      MB.test._twice.forEach(m => m.remove());
      MB.test._twice = [put('mb-places', a), put('markerPane', b)];
      return { drawn: a, html: b, by: drawnAs().map(d => d.by) };
    },

    /* Two of the same label at exactly the same place, in a pane the map draws itself. The map draws one picture
     * and sends one symbol for the two of them - drawing the same thing twice over itself is wasted work - and
     * both markers must still be there to be clicked. Returns what each of them is drawn as. */
    twinsAtOnePoint(at) {
      if (at) {
        const where = MB.map.containerPointToLatLng(MB.kit.point(at.x, at.y));
        const icon = () => MB.kit.divIcon({ className: 'mb-data-icon', iconSize: [22, 22], iconAnchor: [11, 11],
          html: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="rgba(255,255,255,.92)" stroke="#ef6c00" stroke-width="2.3"/></svg>' });
        if (!MB.map.getPane('mb-data-markers')) MB.map.createPane('mb-data-markers').style.zIndex = 366;
        (MB.test._twins || []).forEach(m => m.remove());
        MB.test._twins = [0, 1].map(() => MB.kit.marker(where, { pane: 'mb-data-markers', icon: icon() }).addTo(MB.map));
      }
      return (MB.test._twins || []).map(m => MB.map.drawnMarker(m));   // asked again once they are drawn
    },

    // The map's graphics context taken away, as a driver reset takes it. The browser may hand it back by itself;
    // what a case checks is what the app does when it does not (js/app.js, noMapMessage). The canvas is the engine's
    // own: the page no longer holds it once that message is up.
    loseEngineContext() {
      const canvas = MB.map.engine().getCanvas();
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const lose = gl && gl.getExtension('WEBGL_lose_context');
      if (!lose) return false;
      lose.loseContext();
      MB.test._lost = lose;
      return true;
    },
    // And given back. Resolves once the map is drawn again; false at once when it is not lost, as nothing would come.
    giveEngineContextBack() {
      const gl = MB.map.engine(), canvas = gl.getCanvas();
      const context = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!MB.test._lost || !context.isContextLost()) return Promise.resolve(false);
      return new Promise(resolve => {
        gl.once('style.load', () => gl.once('idle', () => resolve(true)));
        MB.test._lost.restoreContext();
      });
    },
    // Given back, and taken again before the map has read what it was drawing, which it does on the next frame: so no
    // frame comes in between. Resolves once it is gone again.
    loseEngineContextAgain() {
      const gl = MB.map.engine(), ask = window.requestAnimationFrame, cancel = window.cancelAnimationFrame, held = new Map();
      let n = 0;
      window.requestAnimationFrame = fn => { held.set(--n, fn); return n; };
      window.cancelAnimationFrame = id => { if (!held.delete(id)) cancel.call(window, id); };
      return new Promise(resolve => {
        gl.once('webglcontextrestored', () => {
          gl.once('webglcontextlost', () => setTimeout(() => {
            window.requestAnimationFrame = ask;
            window.cancelAnimationFrame = cancel;
            held.forEach(fn => window.requestAnimationFrame(fn));
            resolve(true);
          }, 100));
          MB.test.loseEngineContext();
        });
        MB.test._lost.restoreContext();
      });
    },
    // Taken away in the very breath the next picture of the map is asked for, and given back `ms` later. How many
    // pictures were asked for in all is in MB.test.framesAsked.
    loseEngineContextInFrame(ms) {
      const read = MB.map._readFrame;
      MB.test.framesAsked = 0;
      MB.map._readFrame = function (...a) {
        const frame = read.apply(this, a);
        if (!MB.test.framesAsked++) { MB.test.loseEngineContext(); setTimeout(() => MB.test.giveEngineContextBack(), ms); }
        return frame;
      };
    },
    // Taken away while the next picture is being drawn, before the page can have heard of it.
    loseEngineContextInRender(ms) {
      const read = MB.map._readFrame;
      MB.test.framesAsked = 0;
      MB.map._readFrame = function (...a) {
        if (!MB.test.framesAsked++) MB.map.engine().once('render', () => { MB.test.loseEngineContext(); setTimeout(() => MB.test.giveEngineContextBack(), ms); });
        return read.apply(this, a);
      };
    },
    // A shape moved by so many pixels, straight on the map: no tool, no undo step.
    shiftShape(id, dx, dy) {
      const l = at(id);
      l.setLatLngs([MB.test.ring(id).map(p => { const q = MB.test.toPoint(p.lat, p.lng); return MB.test.toLatLng(q.x + dx, q.y + dy); })]);
    },

    // What the map's own label shop is holding: how many pictures, how many attempts at ones it could not draw,
    // how many it has given up on, and how many it counted as unused at the last sweep.
    pictureStats() { return MB.kit.pictures.stats(); },

    // The icons a data layer or an imported file has drawn, the same way.
    dataIcons() {
      const out = [];
      const sets = (MB.data ? MB.data.catalog().filter(d => d.group) : []).concat(MB.imports ? MB.imports.sets() : []);
      for (const ds of sets) {
        if (!ds.group || !MB.map.hasLayer(ds.group)) continue;
        ds.group.eachLayer(l => { if (l.getLatLng && l.options.icon) { const one = labelOf(l); if (one) out.push(one); } });
      }
      return out;
    },

    // Whether that pane's own layers really are below the first of another pane's: what "under the user's objects"
    // means, read off the engine's own stack and not off the page.
    paneUnder(pane, other) {
      const stack = MB.map.engineLayers();
      const first = name => stack.findIndex(id => id.indexOf('mb-d-' + name + '-') === 0);
      const a = first(pane), b = first(other);
      if (a < 0 || b < 0) return null;
      return a < b;
    },

    // The relief shading as the engine holds it: its layers and sources, and whether it lies right on the base map with
    // everything drawn over it.
    relief() {
      const gl = MB.map.engine(), stack = MB.map.engineLayers(), its = id => id.indexOf('mb-relief-') === 0;
      const i = stack.findIndex(its);
      return { layers: stack.filter(its).length, sources: Object.keys(gl.getStyle().sources).filter(its).length,
        onBase: i > 0 && stack.slice(0, i).every(id => id.indexOf('mb-basemap') === 0) && !stack.slice(i + 1).some(id => id.indexOf('mb-basemap') === 0) };
    },

    // The ground standing up (js/mapkit/terrain.js): whether it does, the share of its height, the engine's sources left
    // of it, the highest it is, the height of the middle, that of the ground under it and whether it is held there, and whether every tile is in.
    ground() {
      const gl = MB.map.engine(), t = gl.terrain, g = MB.map._ground;
      if (g) g._look();
      return { up: MB.map.hasTerrain(), engine: !!t, share: t ? t.exaggeration : 0, high: g ? g._hi : 0, middle: gl.transform.elevation, under: t ? t.getElevationForLngLatZoom(gl.transform.center, gl.transform.tileZoom) : 0, held: !!gl._elevationFreeze,
        whole: !MB.map.reliefLoading() && !MB.map.reliefMissing() && gl.areTilesLoaded(),
        sources: Object.keys(gl.getStyle().sources).filter(id => id.indexOf('mb-ground-') === 0).length };
    },
    // Moves of the camera that take their time, as the app's own buttons make them.
    tiltTo(pitch) { MB.map.setCamera({ pitch }, { animate: true }); },
    glideTo(lat, lng, zoom) { MB.map.setView([lat, lng], zoom, { animate: true }); },
    // Whether the eye has a place in sight, and no hill in front of it.
    inSight(lat, lng) { return MB.map.inSight([lat, lng]); },
    // How see-through an object drawn on the page is: faint while a hill is in front of it.
    faint(id) { const l = at(id), el = l && l.getElement && l.getElement(); return el ? +getComputedStyle(el).opacity : null; },
    // Where the camera itself is: degrees, and meters above the sea.
    eye() { const tr = MB.map.engine().transform, at = tr.getCameraLngLat(); return { lat: at.lat, lng: at.lng, up: tr.getCameraAltitude() }; },
    // How far off its pixel a place comes back that was read at one, over the whole view, at the worst.
    thereAndBack() {
      const s = MB.map.getSize();
      let worst = 0;
      for (let x = 20; x < s.x; x += 60) for (let y = 20; y < s.y; y += 50) worst = Math.max(worst, MB.map.toScreen(MB.map.fromScreen(MB.kit.point(x, y))).distanceTo(MB.kit.point(x, y)));
      return worst;
    },

    // The waits before relief tiles that did not come are asked for again, shortened (js/mapkit/terrain.js).
    reliefAgain(ms) { MB.kit.terrain.againMs.splice(0, Infinity, ms); },
    // The graphics context taken away as a driver does it, `during` run without one, and the context given back.
    // Resolves once the map is drawn again.
    withoutGraphics(during) {
      const gl = MB.map.engine(), canvas = gl.getCanvas(), ext = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      return new Promise(resolve => {
        gl.once('webglcontextlost', () => { during(); setTimeout(() => ext.restoreContext(), 100); });
        gl.once('style.load', () => gl.once('idle', resolve));
        ext.loseContext();
      });
    },

    // How many of a pane's labels the engine is really drawing at this moment (it answers for what is on screen).
    symbolsRendered(pane) {
      const gl = MB.map.engine();
      const ids = MB.map.engineLayers().filter(id => id.indexOf('mb-d-' + pane + '-') === 0 && /-sym$/.test(id));
      if (!ids.length) return 0;
      // The whole map, named as a box: asked without one, the engine takes the options for a point and says so.
      const size = MB.map.getSize();
      return gl.queryRenderedFeatures([[0, 0], [size.x, size.y]], { layers: ids }).length;
    },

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
      const l = at(id);
      // A picture laid on the ground is no element of the page: the map lays it on four corners it works out from
      // the angle the object holds, so what is drawn is the angle its top edge is drawn at.
      if (l && l.mb.type === 'svg' && l.mb.svg && l.mb.svg.mode === 'ground') {
        const c = MB.kit.draw.groundCorners(l);
        return c ? MB.normAngle(MB.edgeAngleXY(MB.map.toScreen(c[0]), MB.map.toScreen(c[1])) - 90) : null;
      }
      const el = drawnEl(l);
      if (!el || !el.isConnected || !el.getClientRects().length) return null;
      const m = l.mb;
      if (m.type === 'marker' && MB.markerShape(m.style) === 'icon' && !MB.iconInner(m.style.markerIcon)) return null;
      const style = getComputedStyle(el), t = style.transform;
      if (!t) return null; // (an element outside the page answers nothing at all)
      // What is drawn, which is the object's own angle and the map's turn together: something that lies on the
      // ground is turned back by the stylesheet as the map turns (.mb-ground-angle), and that turn is a `rotate`
      // property of its own, which no computed transform holds. It is read from the element rather than from the
      // map, because a box being written in holds still while it has the keyboard.
      const ground = style.rotate && style.rotate !== 'none' ? parseFloat(style.rotate) || 0 : 0;
      if (t === 'none') return MB.normAngle(ground);
      const mx = new DOMMatrixReadOnly(t);
      return MB.normAngle(Math.atan2(mx.b, mx.a) * 180 / Math.PI + ground);
    },

    // A point where a click picks the object: on its ink, or inside it where it is filled.
    hitPoint(id) {
      const l = at(id);
      if (!l) return null;
      const m = l.mb, t = m.type;
      if (t === 'marker') { // a pin stands on its point: its head is above it; the small shapes sit on theirs
        const p = cp(l.getLatLng());
        return MB.markerShape(m.style) === 'pin' ? { x: p.x, y: p.y - 18 } : p;
      }
      if (t === 'text') { const ta = l.textBox && l.textBox.area; return ta ? elBox(ta) : cp(l.getLatLng()); } // the middle of its box
      if (t === 'svg') return m.svg && m.svg.mode === 'ground' ? MB.test.center(id) : cp(MB.svgCenter(l));
      if (t === 'circle') return cp(MB.destination(l.getLatLng(), 90, l.getRadius())); // on its edge, due east
      const v = MB.test.vertices(id); // a line, shape or stroke: the middle of its first edge
      if (v.length > 1) return { x: (v[0].x + v[1].x) / 2, y: (v[0].y + v[1].y) / 2 };
      return v[0] || null;
    },
    // Which object a click at this point would pick, top-most first (null: none). The map answers it, because the
    // map is what draws them and what the click would really reach.
    pickAt(x, y) {
      const l = MB.map.drawnAt([x, y], f => !!(f && f.mb));
      return l ? l.mb.id : null;
    },
    // The objects the map is drawing a glow or an identify highlight around, in no particular order.
    highlighted() {
      return Object.keys(MB.featureLayers).filter(id => !!MB.featureLayers[id]._drawHl);
    },
    // The color and width the map is really drawing an object's stroke with, as it has them now - not what the
    // project says, which is the question the panel answers.
    paintOf(id) {
      const l = at(id);
      if (!l || !l.options) return null;
      const o = l.options;
      return { color: o.color, weight: o.weight, opacity: o.opacity, fill: !!o.fill, fillColor: o.fillColor,
        fillOpacity: o.fillOpacity, fillPattern: o.fillPattern || null, dashArray: o.dashArray || null };
    },
    // How many lines the lat/long grid has on the map now (0: none).
    gridLines() {
      const g = MB.grids && MB.grids.group;
      return g && MB.map.hasLayer(g) ? g.getLayers().length : 0;
    },
    // The four corners a picture on the ground covers, as places: what the map really lays it on.
    groundCorners(id) {
      const l = at(id), c = l && MB.kit.draw.groundCorners(l);
      return c ? c.map(p => [p.lat === undefined ? p[0] : p.lat, p.lng === undefined ? p[1] : p.lng]) : null;
    },
    // How far apart two places are on the ground, in meters: what says whether an edit was a similarity of the
    // ground (every point moved the same distance, every side as long as it was) rather than of the picture.
    apart(a, b) { return MB.map.distance(a, b); },
    // The sides of a ring, in meters, in its own order.
    sides(ring) { return ring.map((p, i) => MB.map.distance(p, ring[(i + 1) % ring.length])); },
    // How far each place of one list is from the place of the same number in another.
    moves(was, now) { return was.map((p, i) => MB.map.distance(p, now[i])); },

    // The figures the grid has placed: what each reads and which rail placed it ('v': above a point on the
    // bottom rail, 'h': beside one on the left). A turned map puts a meridian on the left rail and a parallel on
    // the bottom one, so this says the grid is still labeled whatever the bearing. Only the figures that are
    // really on screen are counted.
    gridLabels() {
      return MB.test.overlayLabels('grid')
        .filter(l => l.shown)
        .map(l => ({ text: l.text, cls: /mb-grid-v\b/.test(l.classes) ? 'v' : /mb-grid-h\b/.test(l.classes) ? 'h' : 'other', at: l.at, ll: l.ll, box: l.box }));
    },
    // Whether the base map is really underneath everything the map draws. Only the map can answer it: what is drawn
    // is not elements of the page that a test could read the order of.
    baseMapUnderneath() { return MB.map.baseMapUnderneath(); },
    // Which run of its pane an object is drawn in. Objects of one run share a set of layers, so one of them can only
    // be drawn over another where the layers say so; two that have to be kept apart are in different runs.
    drawRun(id) { return MB.map.drawRunOf(MB.featureLayers[id] || null); },
    // What the map is really drawing for a picture on the ground: where its corners are, how see-through it is,
    // and the picture it is drawing there - which is the object's own and not the one that happened to be at that
    // place before. Null where nothing is drawn for it.
    pictureOf(id) { return MB.map.drawnPictureOf(MB.featureLayers[id] || null); },
    // How many pictures on the ground the map is drawing at all: one layer each, so a picture left behind by an
    // object that no longer exists shows up here as one more than the project holds.
    picturesDrawn() { return MB.map.drawnPictures(); },

    // What a text holds, as the app reads it: its box while it is on the map, the model otherwise.
    textOf(id) { const l = at(id); return l ? MB.features.textOf(l) : null; },

    // The box a text is typed in, while it is on the map.
    textBox(id) { const l = at(id); return (l && l.textBox && l.textBox.area) || null; },

    // Select the text and put the caret in its box, as a click into it leaves things.
    focusText(id) {
      const l = at(id);
      if (!l) return false;
      MB.selectFeature(l);
      try { l.textBox.focus(); } catch (e) { return false; }
      return true;
    },

    // How many draw-tool cursor markers follow the pointer (one while a tool is armed and the pointer has crossed
    // the map, none otherwise). The first point of a rectangle is drawn with the same class and is not one of them.
    drawCursors() {
      return MB.map.getContainer().querySelectorAll('.mb-draw-cursor:not(.rect-start-marker)').length;
    },

    // What "my location" has drawn: where the position is, the dot, the ring of its accuracy and how wide that ring
    // is on the ground, in meters.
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

    // Which tile of the base map's own grid covers a point, as the map is asking for tiles now. Not the spec's own
    // arithmetic: the map's zoom can sit between two levels while tiles only exist at whole ones, and a 512 px
    // provider's grid is one level coarser than the map's zoom, so only the base map can answer this.
    tileCover(lat, lng) {
      const base = MB.baseLayer;
      if (!base) return null;
      const level = base.tileLevel();
      if (level < 0) return null; // (below the first level of this provider's world)
      const p = MB.map.project(MB.kit.latLng(lat, lng), base.tileZoom()).divideBy(base.tileSize()).floor();
      return { x: p.x, y: p.y, z: level }; // z: the level the address names (512 px: one less)
    },

    // What the engine was really told to fetch the base map with, as text: a spec reads it to see that no provider
    // address and no API key is in it - the engine is only ever given an address of the app's own, and a blended
    // base map's sublayers are composed behind that (js/mapkit/basemap.js).
    baseMapTold() {
      const style = MB.map.engine().getStyle(), out = [];
      for (const id of Object.keys(style.sources)) if (id.startsWith('mb-basemap')) out.push(JSON.stringify(style.sources[id]));
      return out;
    },
    // Whether there is a sharper base map to be had for a picture at this many times the screen's pixels, as the
    // base map answers it: null where a level deeper would be past the provider, or would lose a sublayer of a
    // blended map that is drawn at this level.
    sharperBaseMap(scale) { const spec = MB.map.sharperBaseMap(scale); return spec ? { tileSize: spec.options.tileSize, zoomOffset: spec.options.zoomOffset } : null; },
    // The box around what is on screen, and the box the app asks the world for: the second is the first capped to
    // a few screens of ground, because a tilted view runs to the horizon and nothing should be loaded for that.
    viewBox() {
      const box = b => ({ north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest() });
      return { view: box(MB.map.getBounds()), load: box(MB.map.viewBounds()) };
    },
    // What became of the tiles the base map on screen asked for: asked, got, failed, canceled, partial.
    baseMapTally() { return MB.map.baseMapTally(); },
    // Whether the base map on screen has asked for the tiles of this view and has every one of them: nothing it was
    // asked for before is still on its way.
    baseMapIn() { return MB.map.baseMapTally().asked > 0 && MB.map.baseMapLoaded(); },
    // Whether nothing more is about to be asked for: that, and the page has found out why any that failed did (their
    // server is called for it once the map is at rest).
    baseMapAtRest() {
      const base = MB.map.baseMap();
      return MB.test.baseMapIn() && !base._looking && !Array.from(base._lost.values()).some(from => Array.from(from.values()).includes(false));
    },
    // How many tiles of the view have no picture of their own.
    baseMapLacks() { return MB.map.baseMapMissing(); },
    // Whether a density is being forced on the map: a picture is read at one for a frame, and the map has to follow
    // the screen it is on again afterwards.
    densityForced() { return MB.map.engine()._overridePixelRatio !== undefined; },

    // The color the map has drawn at a point, [r, g, b], once it has drawn a frame. The map's own picture, which is
    // the only way to ask what a base map really looks like on it.
    mapPixel(x, y) {
      const gl = MB.map.engine();
      return new Promise(done => {
        gl.once('render', () => {
          const c = gl.getCanvas(), copy = document.createElement('canvas');
          copy.width = c.width;
          copy.height = c.height;
          const ctx = copy.getContext('2d');
          ctx.drawImage(c, 0, 0);
          const scale = c.width / MB.map.getSize().x;
          const d = ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
          done([d[0], d[1], d[2]]);
        });
        gl.triggerRepaint();
      });
    },

    // The largest picture this device's graphics driver will draw, in pixels each way: what the resolutions an
    // export offers are held to (js/export.js).
    maxPicture() { return MB.map.maxFramePixels(); },

    // The addresses the base map asks for grid tile x, y of its own grid (MB.test.tileCover) at the level it is
    // asking at now - not the map's own zoom, which can sit between two levels. A blended source answers with one
    // address per sublayer that covers the level.
    tileUrls(x, y) {
      const base = MB.baseLayer;
      return base ? base.urlsAt(x, y) : [];
    },

    // The tile URLs an offline download of the view as it stands would store, for zooms zMin to zMax: the keys the
    // service worker then answers the map's own tile requests from (js/offline.js), so a download of what is on
    // screen must cover every address the map asks for.
    offlineUrls(zMin, zMax) {
      if (!MB.offline || !MB.tileAddress) return [];
      const urls = MB.offline.areaUrls({ basemap: MB.shownBasemap(), bounds: MB.tileAddress.box(MB.map.getBounds()), zMin, zMax });
      return urls ? Array.from(urls) : [];
    },

    // The height of the ground at a point, in meters (null: no data, or the feature is off), looked up at the detail
    // the map's zoom calls for - the same tile the status line reads. And: nothing left to ask for or to wait for,
    // which is what a spec waits on instead of sleeping.
    elevation(lat, lng) { return MB.elevation.at(lat, lng, { zoom: MB.map.getZoom() }); },
    elevationIdle() { return MB.elevation.idle(); },
    // The elevation tiles waiting to be stored on this device are written, and how many bytes it then holds.
    async elevationStored() { await MB.elevStore.flush(); return MB.elevStore.stored(); }
  };
})(window.MB);
