/* GenGIS - right-click context menus for objects and the map */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;

  MB.contextMenu = {
    el: null, actions: null,

    isOpen() { return !!(this.el && !this.el.classList.contains('hidden')); },

    show(x, y, items) {
      this.hide();
      if (!this.el) {
        const el = document.createElement('ul');
        el.className = 'mb-ctx hidden';
        el.addEventListener('click', e => {
          const li = e.target.closest('li[data-id]');
          if (!li || li.classList.contains('disabled')) return;
          if (li.classList.contains('has-sub')) { this.fit(li.querySelector('ul')); return; }
          const fn = this.actions && this.actions.get(li.dataset.id);
          this.hide();
          if (fn) fn();
        });
        el.addEventListener('mouseover', e => {
          const li = e.target.closest('li.has-sub');
          if (!li) return;
          const sub = li.querySelector('ul');
          if (!sub) return;
          sub.style.left = ''; sub.style.right = '';
          const r = sub.getBoundingClientRect();
          if (r.right > window.innerWidth) { sub.style.left = 'auto'; sub.style.right = '100%'; }
        });
        el.addEventListener('contextmenu', e => e.preventDefault());
        document.body.appendChild(el);
        document.addEventListener('mousedown', e => { if (!e.target.closest('.mb-ctx')) this.hide(); });
        window.addEventListener('blur', () => this.hide());
        window.addEventListener('resize', () => this.hide());
        if (MB.map) MB.map.on('movestart zoomstart', () => this.hide());
        this.el = el;
      }
      this.actions = new Map();
      let n = 0;
      const render = list => list.map(it => {
        if (it.sep) return '<li class="sep"></li>';
        const id = 'm' + (n++);
        if (it.action) this.actions.set(id, it.action);
        const cls = [it.disabled ? 'disabled' : '', it.children ? 'has-sub' : '', it.danger ? 'danger' : ''].filter(Boolean).join(' ');
        return `<li data-id="${id}" class="${cls}"${it.title ? ` title="${esc(it.title)}"` : ''}><span class="lbl">${it.html || esc(it.label)}</span>` +
          (it.hint ? `<span class="hint">${esc(it.hint)}</span>` : '') +
          (it.children ? `<span class="arrow">&#9656;</span><ul class="mb-ctx sub">${render(it.children)}</ul>` : '') + '</li>';
      }).join('');
      this.el.innerHTML = render(items);
      this.el.classList.remove('hidden');
      const w = this.el.offsetWidth, h = this.el.offsetHeight;
      const px = Math.max(4, Math.min(x, window.innerWidth - w - 4));
      const py = Math.max(4, Math.min(y, window.innerHeight - h - 4));
      this.el.style.left = px + 'px';
      this.el.style.top = py + 'px';
    },

    // On a touch screen a row's submenu opens under it (css/app.css), which makes the menu taller: all of it on the
    // screen again, and the submenu in view where the menu scrolls. (At the tap's end, not as it opens: a menu that
    // moved under the finger would put another row there.)
    fit(sub) {
      const top = parseFloat(this.el.style.top) || 0;
      this.el.style.top = Math.max(4, Math.min(top, window.innerHeight - this.el.offsetHeight - 4)) + 'px';
      if (sub && this.el.scrollHeight > this.el.clientHeight) sub.scrollIntoView({ block: 'nearest' });
    },

    hide() { if (this.el) this.el.classList.add('hidden'); }
  };

  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => MB.toast('Copied ' + txt)).catch(() => fallbackCopy(txt));
    } else fallbackCopy(txt);
  }
  function fallbackCopy(txt) {
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ } // (it answers false rather than throwing where it is not allowed)
    document.body.removeChild(ta);
    if (ok) MB.toast('Copied ' + txt);
    else MB.askText('Copy this text:', txt, { readOnly: true }); // nothing copies here: the text to select by hand
  }
  MB.copyText = copyText;

  // "Elevation" in the map menu: a lookup takes as long as the service takes, and meanwhile the user may press
  // somewhere else. Only the latest press may say anything, so a height on screen always belongs to the last point
  // asked about. The answer names what the number is; a reason says for itself what it is.
  let elevPress = 0;
  async function showElevation(ll) {
    const E = MB.elevation, z = MB.map.getZoom(); // the app's own zoom number, which is what the module counts in
    const mine = ++elevPress; // counted before anything is answered, so even a press that is refused silences the ones before it
    if (!(z >= E.minZoom())) { MB.toast(E.reasonText('zoom')); return; } // a press at world scale is not a place
    MB.toast('Looking up elevation…');
    // At the source's full detail, not the zoom on screen: the best height it has for the point pressed.
    const r = await E.lookup(ll.lat, ll.lng, { mapZoom: z });
    if (mine !== elevPress) return;        // another point has been pressed since: that one's answer is the news
    if (r.reason === 'canceled') return;   // the setting was changed under it: that change is its own answer
    const text = r.state === 'value' ? 'Elevation: ' + E.format(r.m, MB.state.units) : E.reasonText(r.reason);
    if (text) MB.toast(text);
  }

  MB.menus = {
    // Right-click on an object
    feature(info) {
      const { layer, latlng, x, y } = info;
      const m = layer.mb;
      const lay = MB.getLayer(m.layerId) || {};
      const locked = MB.isFeatureLocked(layer);
      const center = MB.featureCenter(layer);
      const isPoint = m.type === 'marker' || m.type === 'text' || m.type === 'svg' || m.type === 'circle';
      const items = [
        { label: 'Properties…', action: () => { MB.selectFeature(layer); MB.ui.showTab('props'); } }, // read only when locked
        { label: 'Center map here', action: () => MB.map.panTo(center) },
        { label: 'Zoom to fit', action: () => MB.zoomToFeature(layer) },
        { sep: true },
        { label: 'Copy coordinates', hint: MB.formatLatLng(latlng, 5), action: () => copyText(MB.formatLatLng(latlng, 6)) },
        { label: isPoint ? 'Copy object position' : 'Copy object center', hint: MB.formatLatLng(center, 5), action: () => copyText(MB.formatLatLng(center, 6)) },
        ...((g => g ? [{ label: 'Copy object MGRS', hint: g.text, action: () => copyText(g.text) }] : [])(MB.mgrs && MB.mgrs.forward(center.lat, center.lng, 5))), // the same point as an MGRS reference
        ...(MB.otherInfo ? [{ label: 'Other info', hint: 'Declination', action: () => MB.otherInfo(latlng) }] : []),
        { sep: true }
      ];
      if (m.type === 'text') {
        items.push({ label: 'Edit text', disabled: locked, action: () => { MB.tools.set('select'); MB.selectFeature(layer); try { layer.textBox.focus(); } catch (e) { /* ignore */ } } });
      }
      items.push(
        { label: 'Rename…', disabled: locked, action: async () => {
          const v = await MB.askText('Object name', m.name || '', { yes: 'Rename', yesIcon: 'edit' });
          if (v === null) return;
          if (MB.featureLayers[m.id] !== layer || MB.isFeatureLocked(layer)) return; // (gone or locked while the question was open)
          const name = v.trim();
          if (name === (m.name || '')) return; // the same name: nothing to undo
          m.name = name;
          MB.ui.bindNameTip(layer);
          MB.commit('rename');
          MB.emit('selection', MB.selected);
        } },
        ...(MB.labelTypes.includes(m.type) ? [{ label: MB.getLabel(layer).show ? 'Hide name label' : 'Show name label', disabled: locked, action: async () => {
          const show = !MB.getLabel(layer).show;
          if (show && !m.name) {
            const v = await MB.askText('Object name (shown as the label)', '', { yes: 'Show label', yesIcon: 'eye' });
            if (!v || !v.trim()) return;
            if (MB.featureLayers[m.id] !== layer || MB.isFeatureLocked(layer)) return;
            m.name = v.trim();
          }
          MB.setLabel(layer, { show });
          MB.emit('selection', MB.selected);
        } }] : []),
        ...(MB.canConvert(layer) ? [{ label: MB.convertLabel(layer), disabled: locked, action: () => MB.convertFeature(layer) }] : []),
        { label: 'Duplicate', hint: 'Ctrl+D', action: () => { const n = MB.duplicateFeature(m.id); if (n) MB.selectFeature(n); } }, // a copy of a locked object is not locked
        { label: 'Move to layer', disabled: locked, children: MB.state.layers.slice().reverse().map(l => ({
          label: l.name, disabled: l.id === m.layerId, action: () => MB.moveFeatureToLayer(m.id, l.id)
        })) },
        { label: MB.tools.current === 'move' ? 'Edit vertices (Select tool)' : 'Move whole object (Move tool)', disabled: locked, action: () => {
          MB.tools.set(MB.tools.current === 'move' ? 'select' : 'move');
          MB.selectFeature(layer);
        } },
        ...(MB.canScale(layer) && MB.tools.current !== 'scale' ? [{ label: 'Resize or rotate (Scale tool)', hint: 'K', disabled: locked, action: () => {
          MB.tools.set('scale');
          MB.selectFeature(layer);
        } }] : []),
        { sep: true }
      );
      if (MB.styleKind(m.type)) {
        items.push(
          { label: 'Copy style', action: () => MB.copyStyle(layer) },
          { label: 'Paste style', disabled: !MB.canPasteStyle(layer), action: () => { MB.pasteStyle(layer); if (MB.selected === layer) MB.ui.renderProps(); } }
        );
      }
      if (layer.bringToFront) {
        items.push(
          { label: 'Bring to front', action: () => MB.featureToEdge(layer.mb.id, true) },
          { label: 'Send to back', action: () => MB.featureToEdge(layer.mb.id, false) }
        );
      }
      if (MB.tak && MB.tak.menuItems) items.push(...MB.tak.menuItems(layer)); // sending it to TAK, while a server is connected (js/tak.js)
      items.push(
        { sep: true },
        { label: m.locked ? 'Unlock object' : 'Lock object', action: () => MB.setFeatureLocked(m.id, !m.locked) },
        { label: 'Hide object', hint: 'Layers panel to show', action: () => MB.setFeatureVisible(m.id, false) },
        { label: (lay.locked ? 'Unlock layer "' : 'Lock layer "') + (lay.name || '') + '"', action: () => { MB.setLayerLocked(lay.id, !lay.locked); MB.commit('layer lock'); } },
        { label: 'Delete', hint: 'Del', danger: true, disabled: locked, action: () => MB.removeFeature(m.id) }
      );
      MB.contextMenu.show(x, y, items);
    },

    // Right-click on one of several selected objects
    multi(info) {
      const list = Array.from(MB.multi);
      const lines = list.filter(l => l.mb.type === 'line' || l.mb.type === 'measure-line');
      const gid = MB.selectedGroup(), grp = gid && MB.getLayer(gid);
      MB.contextMenu.show(info.x, info.y, [
        { label: grp ? `Group “${grp.name}” · ${list.length} objects` : list.length + ' objects selected', disabled: true },
        { sep: true },
        ...(grp ? [
          { label: 'Ungroup', action: () => { MB.setLayerGrouped(gid, false); MB.commit('ungroup'); } },
          { label: 'Duplicate layer', hint: 'Ctrl+D', action: () => { const c = MB.duplicateLayer(gid); if (c) MB.selectGroup(c.id); } },
          { sep: true }
        ] : []),
        { label: 'Join lines', disabled: lines.length < 1, hint: lines.length + ' line' + (lines.length === 1 ? '' : 's'), action: () => MB.joinLines(MB.multi) },
        { label: 'Create polygon from lines (keep lines)', disabled: lines.length < 1, action: () => MB.joinLines(MB.multi, { keepLines: true }) },
        ...(list.filter(MB.isJoinableShape).length >= 2 ? [{ label: 'Join shapes', disabled: !MB.shapeUnion(list).polygon, action: () => MB.joinShapes(MB.multi) }] : []),
        { sep: true },
        ...(MB.styleClipboard ? [{ label: 'Paste style', hint: list.filter(MB.canPasteStyle).length + ' of ' + list.length, disabled: !list.some(MB.canPasteStyle), action: () => MB.pasteStyle(MB.multi) }] : []),
        { label: 'Move to layer', children: MB.state.layers.slice().reverse().map(l => ({ label: l.name, action: () => MB.moveMultiToLayer(l.id) })) },
        { label: 'Copy coordinates', hint: MB.formatLatLng(info.latlng, 5), action: () => MB.copyText(MB.formatLatLng(info.latlng, 6)) },
        { sep: true },
        { label: 'Clear selection', hint: 'Esc', action: () => MB.deselect() },
        { label: 'Delete ' + list.length + ' objects', hint: 'Del', danger: true, action: () => MB.deleteMulti() }
      ]);
    },

    // Right-click on the empty map
    map(e) {
      const ll = e.latlng;
      const x = e.originalEvent.clientX, y = e.originalEvent.clientY;
      const hasSvg = Object.keys(MB.state.svgLibrary).length > 0;
      const items = [
        { label: 'Copy coordinates', hint: MB.formatLatLng(ll, 5), action: () => copyText(MB.formatLatLng(ll, 6)) },
        ...((g => g ? [{ label: 'Copy MGRS', hint: g.text, action: () => copyText(g.text) }] : [])(MB.mgrs && MB.mgrs.forward(ll.lat, ll.lng, 5))),
        { label: 'Center map here', action: () => MB.map.panTo(ll) },
        { label: 'Zoom in here', action: () => MB.map.setView(ll, Math.min(MB.map.getMaxZoom ? MB.map.getMaxZoom() : 19, MB.chosenZoom() + 2)) },
        { sep: true },
        { label: 'Add marker here', action: () => {
          const f = MB.restoreFeature({ type: 'marker', latlng: [ll.lat, ll.lng], style: MB.newShapeStyle(true) });
          MB.commit('add marker'); MB.tools.set('select'); if (f) MB.selectFeature(f); MB.noteAdded(f);
        } },
        { label: 'Add text here', action: () => {
          const f = MB.restoreFeature({ type: 'text', latlng: [ll.lat, ll.lng], text: 'Label', style: MB.deepClone(MB.currentStyle) });
          MB.commit('add text'); MB.tools.set('select'); MB.noteAdded(f);
          if (f) { MB.selectFeature(f); try { f.textBox.focus(); f.textBox.area.select(); } catch (err) { /* ignore */ } }
        } },
        { label: 'Place image here', disabled: !hasSvg, action: () => {
          const id = (MB.svgPlace.svgId && MB.state.svgLibrary[MB.svgPlace.svgId]) ? MB.svgPlace.svgId : Object.keys(MB.state.svgLibrary)[0];
          const f = MB.createSvgFeature(ll, id);
          MB.commit('place svg'); MB.tools.set('select'); if (f) MB.selectFeature(f); MB.noteAdded(f);
        } },
        { label: 'Measure from here', action: () => {
          MB.tools.set('measure-distance');
          MB.measure._click({ latlng: ll, containerPoint: MB.map.latLngToContainerPoint(ll) });
        } },
        { sep: true },
        // Only while the feature is on: nothing in this menu may be the first thing to contact the elevation service.
        // A touch screen has no pointer to read the status line with, so this is how a phone asks about a point.
        ...(MB.elevation && MB.elevation.config().on ? [{ label: 'Elevation', action: () => showElevation(ll) }] : []),
        { label: "What's here?", action: async () => {
          MB.toast('Looking up address…');
          try {
            const r = await MB.search.reverse(ll);
            MB.search.showMarker(ll, r.display_name || r.name || 'No address found');
          } catch (err) { MB.toast('Lookup failed: ' + err.message); }
        } },
        ...(MB.otherInfo ? [{ label: 'Other info', hint: 'Declination', action: () => MB.otherInfo(ll) }] : [])
      ];
      if (MB.selected) items.push({ sep: true }, { label: 'Deselect', hint: 'Esc', action: () => MB.deselect() });
      MB.contextMenu.show(x, y, items);
    }
  };
})(window.MB);
