/* GenGIS - preset shapes (the toolbar's Polygon button) and the rectangle's modes
 * - the Polygon button opens a palette beside the toolbar: polygon, triangle, pentagon, hexagon, octagon, star,
 *   lightning; the shape chosen stays on the button, and P goes back to the plain polygon
 * - the polygon itself is the drawing tool's own; the presets are drawn by dragging a box on the map (Shift keeps the
 *   shape's own proportions) or by a click (a default size), and saved as a polygon named after the shape, edited,
 *   measured and styled like any other
 * - the Rectangle button opens a menu of its three modes (MB.rectDraw at the foot of this file); R cycles them
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const DEFAULT_PX = 120; // a shape placed by a click: this wide on screen
  const MIN_DRAG = 6;     // px: less is a click
  // A regular polygon of n corners (or a star of n points), as [x, y] with y down; even ones lie flat on a side.
  const regular = (n, inner) => {
    const pts = [], k = inner ? 2 * n : n, rot = -Math.PI / 2 + (!inner && n % 2 === 0 ? Math.PI / n : 0);
    for (let i = 0; i < k; i++) {
      const a = rot + i * 2 * Math.PI / k, r = inner && i % 2 ? inner : 1;
      pts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    return pts;
  };
  const PRESETS = [
    // the plain polygon the drawing tool makes: the toolbar's own icon (every other preset is drawn from its outline)
    { id: 'polygon', name: 'Polygon', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8.5 6.2-3.2 10H6.7L3.5 9.2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>' },
    { id: 'triangle', name: 'Triangle', pts: regular(3) },
    { id: 'pentagon', name: 'Pentagon', pts: regular(5) },
    { id: 'hexagon', name: 'Hexagon', pts: regular(6) },
    { id: 'octagon', name: 'Octagon', pts: regular(8) },
    { id: 'star', name: 'Star', pts: regular(5, 0.382) },
    { id: 'lightning', name: 'Lightning', pts: [[4, 14], [14, 2], [11.9, 10], [20, 10], [10, 22], [12.1, 14]] }
  ];
  // Each outline fitted to a 0..1 box, with its own width : height.
  PRESETS.forEach(p => {
    if (!p.pts) { p.unit = [[0, 0], [1, 0], [1, 1], [0, 1]]; p.aspect = 4 / 3; return; }
    const xs = p.pts.map(q => q[0]), ys = p.pts.map(q => q[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    p.unit = p.pts.map(([x, y]) => [(x - x0) / w, (y - y0) / h]);
    p.aspect = w / h;
  });
  const byId = id => PRESETS.find(p => p.id === id) || PRESETS[0];

  // The shape as an icon (24 x 24, its proportions kept), or the one it brought.
  function iconSvg(p) {
    if (p.icon) return p.icon;
    const s = 17, w = p.aspect >= 1 ? s : s * p.aspect, h = p.aspect >= 1 ? s / p.aspect : s, x = 12 - w / 2, y = 12 - h / 2;
    const d = p.unit.map(([u, v], i) => (i ? 'L' : 'M') + (x + u * w).toFixed(2) + ' ' + (y + v * h).toFixed(2)).join('') + 'Z';
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
  }

  /* ----- a toolbar button's flyout menu ----- */
  // The shapes palette, the rectangle's modes and the terrain menu (js/terrainui.js) share this: the panel opens beside the toolbar on the side with
  // room (it can be on either side, and docked), the arrow keys walk its items, and it closes on Escape, a click
  // outside, the window resizing or any change of tool. opts: { item: the items' selector, cols: the grid's width,
  // mark: ticks the item in use, beside: what it opens beside instead of the toolbar }.
  const flyouts = [];
  function flyout(btn, pal, opts) {
    document.getElementById('mapwrap').appendChild(pal);
    const api = {
      isOpen() { return !pal.classList.contains('hidden'); },
      open() {
        opts.mark();
        pal.classList.remove('hidden');
        const b = btn.getBoundingClientRect(), wrap = document.getElementById('mapwrap').getBoundingClientRect();
        const tb = (opts.beside || document.getElementById('toolbar')).getBoundingClientRect(), right = tb.left + tb.width / 2 < wrap.left + wrap.width / 2;
        const left = right ? tb.right + 8 : tb.left - 8 - pal.offsetWidth;
        const top = Math.max(wrap.top + 8, Math.min(b.top, wrap.bottom - pal.offsetHeight - 8));
        pal.style.left = (left - wrap.left) + 'px';
        pal.style.top = (top - wrap.top) + 'px';
        btn.setAttribute('aria-expanded', 'true');
        const first = pal.querySelector('.active') || pal.querySelector(opts.item);
        if (first) first.focus();
      },
      close() {
        if (!api.isOpen()) return;
        pal.classList.add('hidden');
        btn.setAttribute('aria-expanded', 'false');
      },
      toggle() { if (api.isOpen()) api.close(); else api.open(); }
    };
    const mine = '#' + pal.id + ', #' + btn.id;
    pal.addEventListener('keydown', e => {
      const items = Array.from(pal.querySelectorAll(opts.item)), i = items.indexOf(document.activeElement);
      const cols = opts.cols || 1;
      const d = (cols > 1 ? { ArrowRight: 1, ArrowDown: cols, ArrowLeft: -1, ArrowUp: -cols } : { ArrowDown: 1, ArrowUp: -1 })[e.key];
      if (d && i >= 0) { e.preventDefault(); items[Math.max(0, Math.min(items.length - 1, i + d))].focus(); }
      if (e.key === 'Escape') { e.stopPropagation(); api.close(); btn.focus(); }
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest(mine)) api.close(); });
    pal.addEventListener('focusout', e => { if (!e.relatedTarget || !e.relatedTarget.closest(mine)) api.close(); }); // tabbed away
    window.addEventListener('resize', () => api.close());
    MB.on('tool', () => api.close());
    flyouts.push(api);
    return api;
  }
  MB.flyout = flyout;
  // The one that is open, closed: whether there was one (Android's back button, js/native.js).
  MB.closeFlyout = () => { const open = flyouts.find(f => f.isOpen()); if (open) open.close(); return !!open; };

  MB.shapes = {
    presets: PRESETS,
    get current() { return byId(MB.settings && MB.settings.shapePreset).id; },
    toolOf(id) { return id === 'polygon' ? 'polygon' : 'shape'; },
    btn: null, palette: null, menu: null, preview: null, down: null, held: null,

    init() {
      MB.rectDraw.init(); // the rectangle tool's three modes and their menu, before anything is drawn
      const btn = this.btn = document.getElementById('shapeBtn');
      if (!btn) return;
      const pal = this.palette = document.createElement('div');
      pal.id = 'shapePalette';
      pal.className = 'tool-flyout shape-palette hidden';
      pal.setAttribute('role', 'menu');
      pal.setAttribute('aria-label', 'Shapes');
      pal.innerHTML = PRESETS.map(p => `<button type="button" role="menuitemradio" data-shape="${p.id}" title="${p.name}" aria-label="${p.name}">${iconSvg(p)}</button>`).join('');
      this.menu = flyout(btn, pal, {
        item: '[data-shape]', cols: 4,
        mark: () => pal.querySelectorAll('[data-shape]').forEach(x => { const on = x.dataset.shape === this.current; x.classList.toggle('active', on); x.setAttribute('aria-checked', on); })
      });
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (MB.tools.current === btn.dataset.tool) { this.close(); MB.tools.set('select'); return; } // drawing: the button puts it away
        this.menu.toggle();
      });
      pal.addEventListener('click', e => {
        const b = e.target.closest('[data-shape]');
        if (!b) return;
        this.choose(b.dataset.shape);
      });
      // drawing a preset: a box dragged on the map
      const c = MB.map.getContainer();
      c.addEventListener('pointerdown', e => this.onDown(e));
      c.addEventListener('pointermove', e => this.onMove(e));
      c.addEventListener('pointerup', e => this.onUp(e));
      c.addEventListener('pointercancel', () => this.cancel());
      MB.map.on('zoomstart', () => this.cancel()); // a zoom mid-drag: the box's start point no longer lies where it did
      this.renderButton();
    },

    // The button shows the shape it draws, and stands for its tool (the toolbar marks the tool in use).
    renderButton() {
      const p = byId(this.current), plain = p.id === 'polygon';
      this.btn.dataset.tool = this.toolOf(p.id);
      this.btn.title = plain ? 'Polygon (P)' : `Polygon: ${p.name} (P)`;
      this.btn.setAttribute('aria-label', plain ? 'Polygon' : `Polygon: ${p.name}`);
      this.btn.innerHTML = iconSvg(p).replace('<svg ', '<svg class="shape-icon" ');
    },

    open() { if (this.menu) this.menu.open(); },
    close() { if (this.menu) this.menu.close(); },

    choose(id) {
      MB.settings.shapePreset = byId(id).id;
      MB.saveSettings();
      this.renderButton();
      this.close();
      const tool = this.toolOf(this.current);
      if (MB.tools.current !== tool) MB.tools.set(tool); // already drawing presets: the next one is this shape
      else MB.emit('tool', tool); // the toolbar and the hint
    },
    // P: a plain polygon, and the button goes back to it (as any tool's key, a second press puts the tool away)
    polygonKey() {
      if (this.current !== 'polygon') {
        MB.settings.shapePreset = 'polygon';
        MB.saveSettings();
        if (this.btn) this.renderButton();
      }
      MB.tools.set('polygon');
    },

    /* ----- drawing a preset by dragging a box ----- */
    // A drag draws, so the map does not pan; a double-click is two shapes' clicks, so it does not zoom either. Only
    // what was really taken is given back, and only here: stop() runs on every change of tool, and handing the map
    // back a zoom another tool had taken for itself is how a double-click meant for drawing ends up zooming.
    start() {
      const m = MB.map;
      this.held = ['dragging', 'boxZoom', 'doubleClickZoom'].filter(h => m[h] && m[h].enabled());
      this.held.forEach(h => m[h].disable());
      m.getContainer().classList.add('mb-shape-draw'); // a finger's drag draws: not a scroll for the browser (app.css)
    },
    stop() { // on any change of tool (start() follows for this one)
      this.cancel();
      if (this.held) { this.held.forEach(h => MB.map[h].enable()); this.held = null; }
      MB.map.getContainer().classList.remove('mb-shape-draw');
    },
    active() { return MB.tools.current === 'shape'; },

    onDown(e) {
      // MB.edit.canStart: the right button, Ctrl or Meta held and a second finger are the map's own press - that is
      // how the camera is turned - and never a shape of ours.
      if (!this.active() || !MB.edit.canStart(e) || e.target.closest('.mb-control, #toolbar, #shapePalette, #rectPalette, .mb-popup')) return;
      e.preventDefault();
      this.down = { p: MB.map.mouseEventToContainerPoint(e), id: e.pointerId };
      if (MB.map.holdGround) MB.map.holdGround(true, 'shape'); // (both ends of the box are read off the same ground)
      try { MB.map.getContainer().setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    },
    onMove(e) {
      if (!this.down || e.pointerId !== this.down.id) return;
      const pts = this.outline(this.down.p, MB.map.mouseEventToContainerPoint(e), e.shiftKey);
      if (!pts) return;
      const ls = Object.assign(MB.toLeafletStyle(MB.newShapeStyle()), { interactive: false, dashArray: '6,4' });
      if (!this.preview) this.preview = L.polygon(pts, ls).addTo(MB.map);
      else this.preview.setLatLngs(pts);
    },
    onUp(e) {
      if (!this.down || e.pointerId !== this.down.id) return;
      const p0 = this.down.p, p1 = MB.map.mouseEventToContainerPoint(e);
      this.cancel();
      let pts = this.outline(p0, p1, e.shiftKey);
      if (!pts) { // a click: the default size, unless it is the second click of a double-click (one shape is enough)
        const last = this.lastClick, now = Date.now();
        this.lastClick = { t: now, p: p0 };
        if (last && now - last.t < 350 && last.p.distanceTo(p0) < MIN_DRAG) return;
        pts = this.outline(p0, null, true);
      }
      this.add(pts);
    },
    cancel() {
      if (this.preview) { MB.map.removeLayer(this.preview); this.preview = null; }
      if (this.down && MB.map.holdGround) MB.map.holdGround(false, 'shape');
      this.down = null;
    },

    /* The outline (lat/lngs) in the box from p0 to p1 (container px), the shape's own proportions with Shift; null
     * for less than a drag. Without p1: centered on p0 at the default size.
     *
     * The box is worked out on the plane of the ground - the map as it would be drawn flat at the same bearing and
     * center (js/mapkit/map.js) - and not in the pixels of the screen: a box dragged out on a tilted screen is a
     * trapezoid of ground, and the shape inside it would come out skewed, its proportions wrong and "the shape's
     * own proportions with Shift" meaning nothing. Flat and north-up a plane pixel is a screen pixel, the same
     * number, so a flat map draws what it always drew.
     */
    outline(p0, p1, keep) {
      const p = byId(this.current);
      const a = MB.map.planeOf(p0), b = p1 ? MB.map.planeOf(p1) : null;
      let x0, y0, w, h;
      if (!b) { w = DEFAULT_PX; h = DEFAULT_PX / p.aspect; x0 = a.x - w / 2; y0 = a.y - h / 2; }
      else {
        let dx = b.x - a.x, dy = b.y - a.y;
        if (Math.abs(dx) < MIN_DRAG && Math.abs(dy) < MIN_DRAG) return null;
        if (keep) { // as wide as the drag allows at the shape's proportions
          const s = Math.max(Math.abs(dx), Math.abs(dy) * p.aspect);
          dx = Math.sign(dx || 1) * s; dy = Math.sign(dy || 1) * s / p.aspect;
        }
        x0 = Math.min(a.x, a.x + dx); y0 = Math.min(a.y, a.y + dy); w = Math.abs(dx); h = Math.abs(dy);
      }
      return p.unit.map(([u, v]) => MB.map.fromPlane([x0 + u * w, y0 + v * h]));
    },

    add(latlngs) {
      const p = byId(this.current);
      const f = MB.restoreFeature({ type: 'polygon', latlngs: [latlngs.map(ll => [ll.lat, ll.lng])], layerId: MB.activeLayer().id, name: p.name, style: MB.newShapeStyle(true) });
      if (!f) return;
      MB.commit('draw ' + p.name.toLowerCase());
      MB.noteAdded(f);
      if (!MB.state.continueDrawing) { MB.tools.set('select'); MB.selectFeature(f); }
    }
  };

  /* ----- the rectangle tool's three modes -----
   * Center (the center, then a corner), Diagonal (two opposite corners, as it always was) and 3 Points (two clicks
   * for one side, a third for the depth: a rectangle at any angle). The mode is remembered on this device and chosen
   * on the toolbar's Rectangle button (R cycles them); which one is in use is all the drawing asks for here, and the
   * corners themselves are worked out where the rectangle is drawn (js/edit/draw.js).
   */
  const RECT_MODES = [
    {
      id: 'center', name: 'Center', title: 'Click the center, then a corner',
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="20" cy="18" r="2.4" fill="currentColor"/></svg>'
    },
    {
      id: 'corner', name: 'Diagonal', title: 'Click one corner, then the opposite corner',
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="4" cy="6" r="2.4" fill="currentColor"/><circle cx="20" cy="18" r="2.4" fill="currentColor"/></svg>'
    },
    {
      id: 'three', name: '3 Points', title: 'Click two points for one side, then a third for the depth',
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12L7.3 17L16.3 11L13 6Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="4" cy="12" r="2.4" fill="currentColor"/><circle cx="13" cy="6" r="2.4" fill="currentColor"/></svg>'
    }
  ];
  const byMode = id => RECT_MODES.find(m => m.id === id) || RECT_MODES[1];

  MB.rectDraw = {
    modes: RECT_MODES,
    btn: null, palette: null, menu: null,

    get mode() {
      const m = MB.settings && MB.settings.rectMode;
      return RECT_MODES.some(x => x.id === m) ? m : 'corner';
    },

    init() {
      this.apply();
      const btn = this.btn = document.getElementById('rectBtn');
      if (!btn) return;
      const pal = this.palette = document.createElement('div');
      pal.id = 'rectPalette';
      pal.className = 'tool-flyout mode-flyout hidden';
      pal.setAttribute('role', 'menu');
      pal.setAttribute('aria-label', 'Rectangle mode');
      pal.innerHTML = RECT_MODES.map(m => `<button type="button" role="menuitemradio" data-rect-mode="${m.id}" title="${m.title}" aria-checked="false">${m.icon}<span>${m.name}</span></button>`).join('');
      this.menu = flyout(btn, pal, {
        item: '[data-rect-mode]',
        mark: () => pal.querySelectorAll('[data-rect-mode]').forEach(b => { const on = b.dataset.rectMode === this.mode; b.classList.toggle('active', on); b.setAttribute('aria-checked', on); })
      });
      // the button is the menu: it never puts the tool away (Esc or V does that)
      btn.addEventListener('click', e => { e.stopPropagation(); this.menu.toggle(); });
      pal.addEventListener('click', e => { const b = e.target.closest('[data-rect-mode]'); if (b) this.choose(b.dataset.rectMode); });
      this.renderButton();
    },

    // The button shows the mode it draws in.
    renderButton() {
      const btn = this.btn;
      if (!btn) return;
      const m = byMode(this.mode);
      btn.title = `Rectangle: ${m.name} (R)`;
      btn.setAttribute('aria-label', `Rectangle: ${m.name}`);
      btn.innerHTML = m.icon.replace('<svg ', '<svg class="shape-icon" ');
    },

    // A mode chosen on the menu: draw in it (already drawing: carry on in the new mode).
    choose(m) {
      if (this.menu) this.menu.close();
      this.setMode(m);
      if (MB.tools.current !== 'rectangle') MB.tools.set('rectangle');
      else MB.emit('tool', 'rectangle'); // the same mode again: the toolbar and the hint all the same
    },

    setMode(m) {
      if (!RECT_MODES.some(x => x.id === m) || m === this.mode) return;
      MB.settings.rectMode = m;
      MB.saveSettings();
      this.apply();
      this.renderButton();
      if (MB.tools.current === 'rectangle') MB.tools.startDraw('rectangle'); // armed afresh: a half-drawn one goes
      MB.emit('tool', 'rectangle'); // the hint's instructions and the buttons
    },

    // The mode after this one, the menu's order round again.
    next() {
      const i = RECT_MODES.findIndex(m => m.id === this.mode);
      return RECT_MODES[(i + 1) % RECT_MODES.length].id;
    },
    // R: the rectangle tool in the mode last used; pressed again, the next mode (the tool stays put)
    key() {
      if (MB.tools.current !== 'rectangle') { MB.tools.set('rectangle'); return; }
      this.setMode(this.next());
    },

    // The center mode's first point is a center, not a corner: the dot there is drawn as an X (css/app.css).
    apply() {
      if (MB.map) MB.map.getContainer().classList.toggle('mb-rect-center', this.mode === 'center');
    }
  };
})(window.MB);
