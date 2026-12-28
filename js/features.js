/* GenGIS - features: shapes, styles, SVG placements, selection, (de)serialization */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  MB.defaultStyle = {
    color: '#e4572e', weight: 3, opacity: 1, dash: 'solid',
    fill: true, fillColor: '#e4572e', fillOpacity: 0.25, fillPattern: 'solid',
    textColor: '#ffffff', textSize: 14, textBg: '#1b1f27', textBgOn: true, textBgOpacity: 1, textFont: 'default',
    textShadowOn: true, textShadowColor: '#000000', textShadowOpacity: 0.6, textShadowBlur: 2, textShadowOffset: 0,
    textBold: false, textItalic: false, textUnderline: false, textStrike: false,
    textAlign: 'center', textHAnchor: 'center', textVAnchor: 'middle',
    textScale: 'screen' // 'screen': the same size at every zoom; 'map': grows and shrinks with the map (textSize at textRefZoom)
  };
  MB.currentStyle = MB.deepClone(MB.defaultStyle);

  // Default style for measurement objects (distance / area).
  MB.defaultMeasureStyle = { color: '#ffd166', weight: 3, opacity: 1, dash: 'solid', fill: true, fillColor: '#ffd166', fillOpacity: 0.18 };
  MB.measureStyle = MB.deepClone(MB.defaultMeasureStyle);

  MB.svgDefaults = { mode: 'pin', widthPx: 48, widthM: 20, rotation: 0, opacity: 1 };

  /* ---------- a color of its own for each new object ----------
   * Unless the user pins a color in the "New shapes" defaults, every new line, shape, marker and measurement takes
   * the next color of the palette: the one used by the fewest existing objects, cycling from the last one handed
   * out. Picking telling colors apart on both light and dark maps is what the palette was chosen for. */
  MB.PALETTE = ['#e4572e', '#2f80ed', '#27ae60', '#9b51e0', '#f2c94c', '#00b8d9', '#eb5757', '#f2994a', '#1abc9c', '#d81b60', '#8d6e63', '#6c8ebf'];
  let lastColor = null;
  // The color the next object would get; with `take`, it is handed out (the cycle moves on).
  MB.nextColor = function (take, from) {
    if (from) { lastColor = from; return from; } // a color that was previewed and then used: the cycle moves on from it
    const used = {};
    Object.keys(MB.featureLayers).forEach(id => { const m = MB.featureLayers[id].mb; const c = m && m.style && String(m.style.color || '').toLowerCase(); if (c) used[c] = (used[c] || 0) + 1; });
    const P = MB.PALETTE, start = (P.indexOf(lastColor) + 1) % P.length;
    let best = P[start], min = Infinity;
    for (let i = 0; i < P.length; i++) { const c = P[(start + i) % P.length], n = used[c] || 0; if (n < min) { min = n; best = c; } }
    if (take) lastColor = best;
    return best;
  };
  function withNextColor(base, take) {
    const s = MB.deepClone(base);
    if (MB.state.autoColor !== false) { const c = MB.nextColor(take); s.color = c; s.fillColor = c; }
    return s;
  }
  MB.newShapeStyle = take => withNextColor(MB.currentStyle, take);
  MB.newMeasureStyle = take => withNextColor(MB.measureStyle, take);

  // The fonts a text can use: web-safe ones, found on every desktop and phone without downloading anything.
  MB.textFonts = {
    default: ['Default', 'var(--font)'],
    arial: ['Arial', 'Arial, Helvetica, sans-serif'],
    verdana: ['Verdana', 'Verdana, Geneva, sans-serif'],
    trebuchet: ['Trebuchet MS', '"Trebuchet MS", Helvetica, sans-serif'],
    georgia: ['Georgia', 'Georgia, serif'],
    times: ['Times New Roman', '"Times New Roman", Times, serif'],
    courier: ['Courier New', '"Courier New", Courier, monospace'],
    impact: ['Impact', 'Impact, "Arial Black", sans-serif']
  };

  // '#rrggbb' at an opacity, as css
  MB.rgba = function (hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a == null ? 1 : +a})`;
  };

  MB.dashStyles = {
    solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted', dashdot: 'Dash-dot', longdash: 'Long dash'
  };

  MB.dashArrayFor = function (style) {
    const w = Math.max(1, +style.weight || 3);
    switch (style.dash) {
      case 'dashed': return `${w * 3} ${w * 2}`;
      case 'dotted': return `0 ${w * 2.2}`;
      case 'dashdot': return `${w * 4} ${w * 2.2} 0 ${w * 2.2}`;
      case 'longdash': return `${w * 7} ${w * 3}`;
      default: return null;
    }
  };

  MB.toLeafletStyle = function (style) {
    const s = Object.assign({}, MB.defaultStyle, style || {});
    const capRound = s.dash !== 'dashed' && s.dash !== 'longdash';
    return {
      color: s.color, weight: +s.weight, opacity: +s.opacity,
      fill: !!s.fill, fillColor: s.fillColor, fillOpacity: +s.fillOpacity,
      dashArray: MB.dashArrayFor(s), lineCap: capRound ? 'round' : 'butt', lineJoin: 'round'
    };
  };

  MB.typeLabels = {
    marker: 'Marker', text: 'Text', line: 'Line', polygon: 'Polygon', rectangle: 'Rectangle',
    circle: 'Circle', svg: 'Image', ink: 'Annotation', 'measure-line': 'Distance measurement', 'measure-area': 'Area measurement'
  };
  MB.isMeasureType = t => t === 'measure-line' || t === 'measure-area';

  MB.commitDebounced = MB.debounce(label => MB.commit(label), 400);
  // Typing in a text is committed a moment after the last keystroke: anything that saves, closes or replaces the
  // project takes that commit first, so the last characters typed are never lost.
  MB.flushEdits = function () { return MB.commitDebounced.flush ? MB.commitDebounced.flush() : false; };

  /* ---------- what a text says ----------
   * A text's content lives in a textarea of Geoman's that only exists on the map: Geoman fills it from the layer's
   * options when the layer is first added, so a text on a hidden layer (or one a zoom rule hides) has a box that was
   * never filled, and reading it would give an empty text. layer.mb.text is the model and is always right; the box is
   * only read while the text is really on the map, and the model is never overwritten from a box that is not.
   * A box that is being typed in and holds nothing is not what the text says either: the user is in the middle of
   * rewriting it, and a save landing in that moment would write the text blank. Until the box loses the keyboard the
   * model keeps the words; blur decides (emptied on purpose: the text goes; empty all along: it stays empty). */
  const textLive = layer => !!(layer && layer.pm && layer.pm.textArea && MB.map && MB.map.hasLayer(layer) && layer.getElement && layer.getElement());
  const boxFocused = layer => !!(textLive(layer) && typeof document !== 'undefined' && document.activeElement === layer.pm.textArea);
  const shownText = layer => (textLive(layer) ? layer.pm.getText() : ((layer.mb && layer.mb.text) || '')); // what its box says, as it stands
  MB.features = {
    // What a text holds: the box on the map while it is there and says something, the model otherwise.
    textOf(layer) {
      const m = layer && layer.mb;
      if (!m) return '';
      const shown = shownText(layer);
      if (!shown.trim() && boxFocused(layer)) return m.text || ''; // still being written in: not blank yet
      return shown;
    },
    // A text box being typed in: nothing replaces the project under the user's hands (js/cloudsync.js). The window
    // must have the keyboard too — the caret stays in the box while the app sits in the background, and a project
    // left like that would never take a cloud change again.
    textFocused() {
      if (typeof document === 'undefined') return false;
      if (document.hasFocus && !document.hasFocus()) return false;
      const el = document.activeElement;
      return !!(el && el.tagName === 'TEXTAREA' && el.classList && el.classList.contains('pm-textarea') && !el.readOnly);
    },
    // What a text says, set from somewhere other than its own box (the Text field in Properties): the model, what
    // Geoman fills the box with, and the box itself while it is on the map. The caller saves.
    setText(layer, text) {
      if (!layer || !layer.mb) return;
      const v = text == null ? '' : String(text);
      layer.mb.text = v;
      layer.options.text = v;
      if (textLive(layer) && layer.pm.getText() !== v) { try { layer.pm.setText(v); } catch (e) { /* no box yet */ } }
    }
  };

  // A text's box is filled from the model when the layer reaches the map: a text made on a hidden layer, or hidden
  // and shown again, keeps what it says.
  function fillTextArea(layer) {
    const want = (layer.mb && layer.mb.text) || '';
    layer.options.text = want; // what Geoman fills the box with when it first gets there
    // (a box that already says it is left alone: a text box just placed holds nothing, and nothing is what it says)
    if (!textLive(layer) || layer.pm.getText() === want) return;
    try { layer.pm.setText(want); } catch (e) { /* no box yet */ }
  }

  /* ---------- a text being written ----------
   * A text box just placed on the map holds nothing yet. Until the first character is typed it is a draft: out of the
   * project (nothing saved, nothing uploaded) and out of undo history, so adding a text with content is one undo step
   * and a box abandoned empty leaves no trace at all. */
  let draft = null;
  // The box before it, if the user went straight on to another one: its words are saved (which settles it), and an
  // empty one goes without a trace, rather than being left behind as a draft nothing speaks for any more.
  // (A draft is judged by the box as it stands, not by MB.features.textOf: a new box the user wrote in and emptied
  //  again holds nothing, whatever words the model is still keeping for it until it is left.)
  MB.features.startDraft = function (layer) {
    const prev = draft;
    draft = layer || null; // the new box is the draft from here on: the commit below must not take it into the project
    if (!prev || prev === draft) return;
    if (shownText(prev).trim()) { MB.commit('text'); return; } // the words of the box before it are saved
    MB.removeFeature(prev.mb.id, { silent: true }); // and an empty one goes without a trace
    MB.emit('features');
  };
  MB.features.draft = () => draft;
  MB.features.isDraft = layer => !!draft && draft === layer;
  // A draft that holds something becomes part of the project, in the step that is being committed: only MB.commit
  // settles one, so a save that lands between the first character and the next commit can never put a text into the
  // saved project that no undo step holds (js/store.js, js/project.js).
  MB.features.settleDraft = function () {
    if (draft && shownText(draft).trim()) draft = null;
    return draft;
  };
  // A commit of typing that is still waiting, dropped: the box has been emptied since, and that commit would save
  // half-deleted words as a step of their own. Only a text's own commit is dropped: the debounce is shared with
  // styling, moving and labeling.
  function dropPendingTextCommit() {
    const p = MB.commitDebounced.pending && MB.commitDebounced.pending();
    if (p && p[0] === 'text') MB.commitDebounced.cancel();
  }

  // A draft given up empty: off the map and out of the object list, with nothing saved and no undo step.
  MB.features.dropDraft = function (layer) {
    const l = layer || draft;
    if (!l || draft !== l) return false;
    draft = null;
    MB.removeFeature(l.mb.id, { silent: true });
    MB.emit('features');
    return true;
  };
  /* The box the keyboard is in, left before its text goes from the map: a layer or an object hidden, a layer deleted,
   * an undo, another project opened. The browser blurs a box as it goes from the page, and by then it is too late for
   * the rules of a box that is left (textWentOut below): an empty one is removed in the middle of being removed, which
   * the page answers with an error and the rest of the change is never done, and the words typed are committed in the
   * same step as what took them away. So it is left first, as a click anywhere else leaves it.
   * going(layer): whether that text is one of those that go (left out: whichever it is). */
  MB.features.leaveText = function (going) {
    // (asked of the box the keyboard is in, never of the objects: this runs for each of them after every zoom)
    const box = typeof document !== 'undefined' && document.activeElement, l = box && box._mbText;
    if (!l || !l.mb || MB.featureLayers[l.mb.id] !== l || !boxFocused(l) || (going && !going(l)) || !l.pm.disable) return;
    l.pm.disable();
    // With another window in front the browser says nothing of a box that is left, so the rules are asked here (after
    // a blur that was heard there is nothing left for them to do).
    textWentOut(l);
  };

  /* ---------- the project being rebuilt ----------
   * Opening a project, an undo and a redo take every object off the map and build it again. A text box taken off the
   * map is blurred by the browser as it goes, and Geoman announces a blur of its own when the text leaves edit mode:
   * neither is the user leaving a box, and acting on one in the middle of a rebuild (a commit, a removal) would
   * corrupt what is being rebuilt. Nothing is decided while this is on (js/project.js). */
  let rebuilding = 0;
  MB.features.rebuild = function (fn) {
    rebuilding++;
    try { return fn(); } finally { rebuilding--; }
  };
  // The one object being taken away right now: its box is blurred as its element leaves the page, and that blur is
  // the removal's doing and not the user leaving the box. (It happens while the object is still in the project, so
  // the rules below would take the blur for the user's and save, or delete, a text that is already on its way out.)
  let removing = null;

  /* ---------- add / remove ---------- */

  MB.addFeature = function (layer, meta) {
    meta = meta || {};
    const id = meta.id || MB.uid();
    let layerId = meta.layerId;
    if (!layerId || !MB.groups[layerId]) layerId = MB.activeLayer().id;
    layer.mb = {
      id, layerId, type: meta.type || 'polygon', name: meta.name || '',
      style: meta.style ? MB.deepClone(meta.style) : MB.deepClone(MB.currentStyle),
      text: meta.text, svg: meta.svg ? MB.deepClone(meta.svg) : undefined,
      visible: meta.visible !== false, locked: !!meta.locked,
      label: meta.label ? MB.deepClone(meta.label) : undefined,
      zoom: MB.normZoomRule(meta.zoom)
    };
    if (layer.mb.type === 'text') {
      layer.mb.rotation = MB.normAngle(meta.rotation); // how far the text is turned (its box is rotated in CSS)
      layer.mb.text = typeof meta.text === 'string' ? meta.text : '';
      fillTextArea(layer); // what its box is filled with when it reaches the map
      // Whenever it gets there its box says what it holds and looks as the project says. A text that was hidden when
      // the project was opened has no box at all until its layer is shown (the box is the element's, and there is no
      // element until the map draws one), so the styling it was given then reached nothing: without this it comes
      // back in the app's default face, and without the mark that says which text's box it is.
      layer.on('add', () => { fillTextArea(layer); MB.applyTextStyle(layer); });
    }
    if (meta.attrs && typeof meta.attrs === 'object' && Object.keys(meta.attrs).length) layer.mb.attrs = MB.deepClone(meta.attrs); // its fields' values (attrtable.js)
    // measurements ticked to show on the map (only those the type has: a converted object may have carried others)
    const shown = MB.measureKeys(layer.mb.type).filter(k => (meta.showMeasures || []).includes(k));
    if (shown.length) layer.mb.showMeasures = shown;
    MB.featureLayers[id] = layer;
    const g = MB.groups[layerId];
    if (!g.hasLayer(layer)) {
      if (MB.map.hasLayer(layer)) MB.map.removeLayer(layer);
      g.addLayer(layer);
    }
    MB.applyStyle(layer, {}, { noCommit: true });
    bindFeatureEvents(layer);
    MB.updateTooltip(layer);
    if (layer.mb.name && MB.ui && MB.ui.bindNameTip) MB.ui.bindNameTip(layer); // its name on hover (opened, imported, undone)
    if (!shownNow(layer)) { removeSegLabels(layer); g.removeLayer(layer); MB.updateLabel(layer); }
    hookZoom();
    MB.applyZOrderSoon();
    MB.emit('features');
    return layer;
  };

  /* ---------- zoom display ---------- */
  // A zoom rule as stored, whatever a project file held: on, '>' or '<', and a level 0-22 in quarter steps (or none).
  MB.ZOOM_STEP = 0.25; // the map's zoomSnap: the levels it settles on, and that a rule can name
  MB.snapZoom = z => Math.round(z / MB.ZOOM_STEP) * MB.ZOOM_STEP;
  MB.normZoomRule = function (z) {
    if (!z || typeof z !== 'object') return undefined;
    const v = parseFloat(z.level), level = isFinite(v) ? Math.max(0, Math.min(22, MB.snapZoom(v))) : null;
    return { on: !!z.on && level != null, op: z.op === '<' ? '<' : '>', level }; // no level: no rule
  };
  // An object can be shown only above or below a zoom level: mb.zoom = { on, op: '>' | '<', level }. The comparison
  // is strict ('>' 12: from 12.25 on, the map zooms in quarter steps).
  MB.zoomAllows = function (layer, zoom) {
    const z = layer.mb && layer.mb.zoom;
    if (!z || !z.on || z.level == null || !isFinite(+z.level) || !MB.map) return true;
    const at = zoom == null ? MB.map.getZoom() : zoom;
    return z.op === '<' ? at < +z.level : at > +z.level;
  };
  // On the map: its own eye on and the zoom allowing it (the layer's eye is its group's business). The selected
  // object stays shown, so the rule being edited does not take it away.
  function shownNow(l) { return l.mb.visible !== false && (MB.zoomAllows(l) || MB.selected === l || !!(MB.multi && MB.multi.has(l))); }
  MB.shownNow = shownNow;
  // Put an object on or off its layer for its zoom rule (after a zoom, a selection change or an edit of the rule).
  MB.applyZoomDisplay = function (l) {
    const g = MB.groups[l.mb.layerId];
    if (!g || l.mb.visible === false) return;
    const show = shownNow(l);
    // (its tooltips stay bound while it is off the map: a permanent one reopens as it comes back, a hover name is kept)
    if (show && !g.hasLayer(l)) {
      g.addLayer(l); updateSegLabels(l); MB.updateLabel(l); MB.applyFeatureOrder(l.mb.layerId);
    } else if (!show) {
      MB.features.leaveText(f => f === l);
      if (MB.featureLayers[l.mb.id] !== l) return; // (it held nothing, and went with its box)
      removeSegLabels(l); if (g.hasLayer(l)) g.removeLayer(l); MB.updateLabel(l);
    }
  };
  const ruled = () => Object.keys(MB.featureLayers).map(id => MB.featureLayers[id]).filter(l => l.mb.zoom && l.mb.zoom.on);
  let zoomRuleHooked = false;
  function hookZoom() {
    if (zoomRuleHooked || !MB.map) return;
    zoomRuleHooked = true;
    MB.map.on('zoomend', () => {
      const list = ruled();
      list.forEach(MB.applyZoomDisplay);
      if (list.length) MB.emit('zoomdisplay');
    });
    MB.on('selection', () => ruled().forEach(MB.applyZoomDisplay)); // the object left behind may hide now
  }

  MB.isFeatureLocked = function (layer) {
    const lay = MB.getLayer(layer.mb.layerId);
    return !!(layer.mb.locked || (lay && lay.locked));
  };

  // Objects of a layer, bottom-most first (draw order).
  MB.layerFeatures = function (layerId) {
    return Object.keys(MB.featureLayers).map(id => MB.featureLayers[id]).filter(f => f.mb.layerId === layerId);
  };

  MB.setFeatureVisible = function (id, visible) {
    if (!visible) MB.features.leaveText(f => f.mb.id === id);
    const l = MB.featureLayers[id];
    if (!l) return; // (an empty text goes with its box)
    l.mb.visible = !!visible;
    const g = MB.groups[l.mb.layerId];
    if (visible) {
      if (shownNow(l) && !g.hasLayer(l)) g.addLayer(l);
      MB.updateTooltip(l);
      MB.updateLabel(l);
      MB.applyFeatureOrder(l.mb.layerId);
    } else {
      if (!MB.groupOf(l)) MB.dropFromSelection(f => f === l); // a group's object stays in its group
      removeSegLabels(l);
      g.removeLayer(l);
      if (MB.map.hasLayer(l)) MB.map.removeLayer(l);
    }
    MB.emit('features');
    MB.commit('object visibility');
  };

  MB.setFeatureLocked = function (id, locked) {
    const l = MB.featureLayers[id];
    if (!l) return;
    l.mb.locked = !!locked;
    if (MB.selected === l) { MB.deselect(); MB.selectFeature(l); } // still selected: editable or read only now
    MB.emit('features');
    MB.commit('object lock');
  };

  // Re-apply the draw order of the objects (paths / image overlays; markers keep their pane order). Every layer is
  // restacked: the layers above this one must stay above it.
  MB.applyFeatureOrder = function () { MB.applyZOrder(); };

  // Put an object at the top (or bottom) of its layer's order.
  function placeFeature(id, top) {
    const ids = Object.keys(MB.featureLayers).filter(k => k !== id);
    if (top) ids.push(id); else ids.unshift(id);
    const next = {};
    ids.forEach(k => { next[k] = MB.featureLayers[k]; });
    MB.featureLayers = next;
  }
  MB.featureToEdge = function (id, top) {
    if (!MB.featureLayers[id]) return;
    placeFeature(id, top);
    MB.applyZOrder();
    MB.emit('features');
    MB.commit(top ? 'bring to front' : 'send to back');
  };

  // Move an object one step up (+1, towards the top) or down (-1) within its layer.
  MB.moveFeature = function (id, delta) {
    const l = MB.featureLayers[id];
    if (!l) return;
    const ids = Object.keys(MB.featureLayers);
    const i = ids.indexOf(id);
    let j = i + (delta > 0 ? 1 : -1);
    while (j >= 0 && j < ids.length && MB.featureLayers[ids[j]].mb.layerId !== l.mb.layerId) j += (delta > 0 ? 1 : -1);
    if (j < 0 || j >= ids.length) return;
    const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
    const next = {};
    ids.forEach(k => { next[k] = MB.featureLayers[k]; });
    MB.featureLayers = next;
    MB.applyFeatureOrder(l.mb.layerId);
    MB.emit('features');
    MB.commit('reorder objects');
  };

  MB.removeFeature = function (id, opts) {
    const l = MB.featureLayers[id];
    if (!l) return;
    if (l.mb.locked && !(opts && (opts.silent || opts.force))) { MB.toast('Object is locked. Unlock it first.'); return; }
    if (draft === l) draft = null; // a text being written, removed by any other means
    if (MB.selected === l) MB.deselect();
    if (MB.multi && MB.multi.has(l)) MB.multi.delete(l);
    removeSegLabels(l);
    const g = MB.groups[l.mb.layerId];
    const was = removing;
    removing = l; // (what its box says as it goes is nobody's doing: see `removing` above)
    try {
      if (g) g.removeLayer(l);
      if (MB.map.hasLayer(l)) MB.map.removeLayer(l);
    } finally { removing = was; }
    delete MB.featureLayers[id];
    if (!opts || !opts.silent) { MB.emit('features'); MB.commit('delete'); }
  };

  MB.moveFeatureToLayer = function (id, layerId) {
    MB.features.leaveText(f => f.mb.id === id);
    const l = MB.featureLayers[id];
    if (!l || !MB.groups[layerId] || l.mb.layerId === layerId) return;
    const wasSelected = MB.selected === l;
    if (wasSelected) MB.deselect();
    removeSegLabels(l);
    MB.groups[l.mb.layerId].removeLayer(l);
    l.mb.layerId = layerId;
    placeFeature(id, true); // it lands on top of the objects of its new layer
    if (shownNow(l)) { MB.groups[layerId].addLayer(l); updateSegLabels(l); MB.updateLabel(l); }
    MB.applyZOrder();
    if (wasSelected && MB.getLayer(layerId).visible) MB.selectFeature(l);
    MB.emit('features');
    MB.commit('move to layer');
  };

  // A copy of a layer and all its objects, right above it (made active). Its objects are copies as Duplicate makes
  // them (not locked); the layer is shown, hidden and grouped as the original, and never locked.
  MB.duplicateLayer = function (id) {
    const src = MB.getLayer(id);
    if (!src) return null;
    const copy = MB.batch(() => {
      const c = MB.createLayer(src.name + ' copy', { visible: src.visible, grouped: src.grouped, fields: src.fields });
      const arr = MB.state.layers;
      arr.splice(arr.indexOf(c), 1);
      arr.splice(arr.indexOf(src) + 1, 0, c);
      MB.layerFeatures(id).forEach(f => {
        const d = MB.serializeFeature(f);
        d.id = MB.uid(); d.layerId = c.id;
        delete d.locked;
        MB.restoreFeature(d);
      });
      MB.applyZOrder();
      MB.emit('layers'); MB.emit('features');
      return c;
    });
    MB.commit('duplicate layer');
    MB.toast(`Duplicated layer “${src.name}” (${MB.layerFeatures(copy.id).length} objects)`);
    return copy;
  };

  MB.duplicateFeature = function (id) {
    const l = MB.featureLayers[id];
    if (!l) return null;
    const d = MB.serializeFeature(l);
    d.id = MB.uid();
    d.name = d.name ? d.name + ' copy' : '';
    delete d.locked; // a copy is made to be changed (on a locked layer it stays read only)
    const n = MB.restoreFeature(d);
    MB.commit('duplicate');
    return n;
  };

  // Where the pointer was, for an object's event: a marker's, text's or SVG's event carries its anchor. A position
  // outside the map (a keyboard activation reports 0, 0 or none) falls back to the event's own point. x, y: the
  // place on screen (for a menu).
  function pointerAt(e) {
    const oe = e.originalEvent, r = MB.map.getContainer().getBoundingClientRect();
    if (oe && oe.clientX != null && oe.clientX >= r.left && oe.clientX <= r.right && oe.clientY >= r.top && oe.clientY <= r.bottom) {
      return { latlng: MB.map.mouseEventToLatLng(oe), cp: MB.map.mouseEventToContainerPoint(oe), x: oe.clientX, y: oe.clientY };
    }
    const cp = e.containerPoint || MB.map.latLngToContainerPoint(e.latlng);
    return { latlng: e.latlng, cp, x: r.left + cp.x, y: r.top + cp.y };
  }

  // A turned rectangle moved by a drag that moved every corner by the same degrees, which is not the same distance
  // in the projection: the shape comes out slightly skewed. It is squared up again here (same center, turn and
  // size), so a hundred drags do not pile the skew up into a parallelogram. (The Move tool's own drag moves every
  // corner by the same pixels instead, which keeps a rectangle a rectangle - js/scaletool.js.)
  function resquare(layer) {
    if (!layer.mb || layer.mb.type !== 'rectangle' || !layer.getLatLngs) return;
    const ring = (layer.getLatLngs() || [])[0] || [];
    if (!MB.rectRing(ring)) return; // upright (or no longer four corners): nothing to square
    const sq = MB.squareRect(ring);
    if (!sq) return;
    layer.setLatLngs(sq.map(p => L.latLng(p.lat, p.lng)));
  }
  MB.resquare = resquare; // (the Move tool's drag squares up what it let go of: js/scaletool.js)

  // What a finished change to an object's geometry means for the rest of the app: its labels, the panels, and one
  // undo step for the whole gesture that made it (never one per move). The label is what the step is called:
  // 'edit' for a point moved or taken away, 'move' for a whole object. js/edit/ and the drags call these.
  MB.featureEdited = function (layer, label) {
    MB.updateTooltip(layer);
    MB.emit('featurechange', layer);
    MB.commitDebounced(label || 'edit');
  };
  // And while it is still being moved: its labels and the box around it follow, and nothing is saved.
  MB.featureMoving = function (layer) {
    MB.updateTooltip(layer);
    MB.scaler.follow(layer);
  };

  function bindFeatureEvents(layer) {
    if (layer._mbBound) return;
    layer._mbBound = true;
    layer.on('click', e => {
      const t = MB.tools.current;
      if (!MB.tools.picks(t) && t !== 'present') return;
      const shift = e.originalEvent && e.originalEvent.shiftKey;
      if (t !== 'present') { // locked objects too: selected, but not editable (selectFeature)
        L.DomEvent.stopPropagation(e);
        if (shift) MB.toggleMulti(layer); else MB.selectFeature(layer);
        if (MB.ui && MB.ui.revealFeature) MB.ui.revealFeature(layer);
        if (shift) return;
      }
      // Objects draw above the data layers, so the data under one is only reachable from here: the same popup as
      // a click on the data, with the objects at this point listed first (the clicked one, in front, first
      // and expanded). Nothing opens where there is no data and no object with attributes, nor with the Move tool (a
      // click there ends a drag).
      if (shift || t === 'move' || t === 'scale' || !MB.data || !MB.data.identify) return;
      // The click that ends a drag belongs to the drag and to nothing else: it must not open what is under the
      // object it just dropped. The drag is over by the time that click arrives, so the mark it left is what says
      // so (js/tools.js reads the same one for a click on the map, and the next press clears it).
      if (MB.edit.busy() || MB.tools.afterDrag) return;
      const oe = e.originalEvent, { latlng, cp } = pointerAt(e);
      const own = MB.data.objectsAt(latlng, cp);
      const at = own.indexOf(layer); if (at > 0) own.splice(at, 1); if (at !== 0) own.unshift(layer); // the clicked one first (it is the one in front), wherever on it the click was
      MB.data.identify(latlng, cp, null, { own, open: layer });
      if (oe) oe._mbIdentified = true; // presenting, the click goes on to the map: its popup is already open
    });
    // The browser sends the click that follows a drag to the map rather than to what the drag began on: the handle
    // or the object has moved away from under the pointer, the further the more the drag ended on a catch. Read as
    // a click on the map, it would drop the selection the user is still working with, or pick up whatever happens to
    // lie where the pointer came to rest (js/tools.js: the first click after a drag is not one). A drag that is
    // MB.edit.gesture says this itself when it ends; a marker the map drags by itself says it here.
    layer.on('dragstart', () => { MB.tools.afterDrag = true; });
    layer.on('contextmenu', e => {
      if (MB.presenter && MB.presenter.active) return;
      if (!MB.tools.picks(MB.tools.current)) return;
      const tgt = e.originalEvent && e.originalEvent.target;
      if (tgt && tgt.tagName === 'TEXTAREA' && !tgt.readOnly && document.activeElement === tgt) return; // native menu while typing
      L.DomEvent.stop(e);
      const { latlng, x, y } = pointerAt(e); // the menu's place, its coordinates and Other info: the pointer's
      if (MB.multi.size > 1 && MB.multi.has(layer)) {
        MB.emit('multi-contextmenu', { layer, latlng, x, y });
        return;
      }
      MB.selectFeature(layer);
      const info = { layer, latlng, x, y };
      MB.emit(MB.multi.size > 1 && MB.multi.has(layer) ? 'multi-contextmenu' : 'feature-contextmenu', info); // a group's object: the group's menu
    });
    layer.on('dragend', () => { resquare(layer); MB.featureEdited(layer, 'move'); });
    layer.on('drag', () => MB.featureMoving(layer));
    layer.on('pm:textchange', e => {
      // Only a box on the map says what a text holds: off the map Geoman's resize reports an empty box (it was never
      // filled), which must never wipe the text.
      if (!textLive(layer)) return;
      // Nothing in the box: that is not yet what the text says (see "what a text says" above), so the model keeps
      // its words and the commit the words just deleted armed is dropped - blur decides what the emptying means.
      if (!e.text.trim()) { dropPendingTextCommit(); return; }
      const same = e.text === layer.mb.text;
      layer.mb.text = e.text;
      // Geoman focuses a box it has just drawn before it tells the app the text exists (pm:create), so the first
      // focus of a new text is never seen: with none seen, the first words typed stand for what the box held when
      // the user went into it, so blur can tell a text the user emptied from one that was empty all along.
      if (layer._mbTextHad == null) layer._mbTextHad = e.text;
      // Typing is always saved, even when it brings the box back to the words the text already held (emptying it in
      // between dropped the commit that was waiting). A box filled from the model as the layer reaches the map is
      // nobody's edit: nothing to save there.
      if (!same || boxFocused(layer)) MB.commitDebounced('text');
    });
    layer.on('pm:textfocus', () => textWentIn(layer));
    layer.on('pm:textblur', () => textWentOut(layer));
  }

  /* ---------- the keyboard going into a text box and out of it again ---------- */

  // Nothing is decided for a text that is no longer in the project, or while the project is being rebuilt: taking a
  // box off the map blurs it, and a blur from that is the rebuild's doing, not the user's.
  const decides = layer => !!layer.mb && MB.featureLayers[layer.mb.id] === layer && !rebuilding && removing !== layer;

  function textWentIn(layer) {
    if (!decides(layer)) return;
    const had = MB.features.textOf(layer); // what it said when the user went into it
    // A box just placed holds nothing and remembers nothing: the first character typed is then what it held when the
    // user went into it (see pm:textchange above), which is what lets blur tell a text the user emptied from one
    // that was empty all along. A text placed with the Text tool is focused the moment its box is there, so that
    // focus is this one; the drawing plugin focused its box before it said the text existed, so the app never saw
    // that first focus at all, and what is decided from here on has not changed. An empty text that is no draft -
    // one a project holds - remembers its empty words, and is left alone when it is left.
    layer._mbTextHad = MB.features.isDraft(layer) && !had.trim() ? null : had;
  }

  // What the box says is what the text says from now on. Nothing in it: a text just placed and never written in goes
  // without a trace; one the user emptied is deleted like any object (undoable, and said so); one that was already
  // empty stays the empty text it was (saved as it is now, which is a step only if something really changed).
  function textWentOut(layer) {
    if (!decides(layer)) return;
    const txt = shownText(layer), had = layer._mbTextHad;
    if (txt.trim()) { layer.mb.text = txt; layer._mbTextHad = txt; MB.commit('text'); return; }
    // Only another window in front (to copy the words that belong here, say): the box is still what the page's
    // keyboard is in, and an empty one waits for its words. What it means is decided when it is really left.
    if (boxFocused(layer)) return;
    layer._mbTextHad = null;
    if (MB.features.isDraft(layer)) { MB.features.dropDraft(layer); return; }
    if (had && had.trim()) {
      MB.removeFeature(layer.mb.id);
      MB.toast('Text emptied, so it was removed. Undo brings it back.', 4500);
      return;
    }
    MB.features.setText(layer, txt); // (the model may still hold words it was written in and cleared of again)
    MB.commit('text');
  }

  /* ---------- style ---------- */

  MB.applyStyle = function (layer, patch, opts) {
    opts = opts || {};
    const t = layer.mb.type;
    if (t === 'text' && patch) textSizing(layer.mb.style, patch = Object.assign({}, patch));
    const st = Object.assign(layer.mb.style, patch || {});
    if (layer instanceof L.Path) {
      const ls = MB.toLeafletStyle(st);
      if (t === 'line' || t === 'measure-line' || t === 'ink') ls.fill = false; // open lines are never filled
      layer.setStyle(ls);
      if (MB.fillPattern) MB.fillPattern.apply(layer, ls.fill ? st : null); // a hatch/dot/grid fill over the flat one
      if (MB.isMeasureType(t)) updateSegLabels(layer);
    }
    else if (t === 'marker') {
      layer.setIcon(MB.markerIcon(st));
      if (MB.markerShape(st) === 'icon' && !MB.iconData && MB.icons) MB.icons.need(); // drawn as a dot until the icon set is there
      const el = layer.getElement && layer.getElement();
      if (el && (MB.selected === layer || (MB.multi && MB.multi.has(layer)))) L.DomUtil.addClass(el, 'mb-selected');
      // (the move cursor is the tool's own, on the map itself: css/app.css, #map.mb-move)
      if (patch && ('markerShape' in patch || 'markerSize' in patch)) { // its name label and measurements sit around the new shape
        if (MB.ui && MB.ui.bindNameTip) MB.ui.bindNameTip(layer); else { MB.updateLabel(layer); MB.updateTooltip(layer); }
      }
    }
    else if (t === 'text') MB.applyTextStyle(layer);
    else if (t === 'svg') MB.refreshSvg(layer);
    if (!opts.noCommit) MB.commitDebounced('style');
  };

  // The icon set has just loaded: every marker drawn as a placeholder dot until now is drawn again.
  MB.refreshIconMarkers = function () {
    Object.keys(MB.featureLayers).forEach(id => {
      const l = MB.featureLayers[id];
      if (l && l.mb && l.mb.type === 'marker' && MB.markerShape(l.mb.style) === 'icon') MB.applyStyle(l, {}, { noCommit: true });
    });
    if (MB.scaler) MB.scaler.place(); // the Scale box around the one selected: around the icon now, not the dot
  };

  // Text that scales with the map: its size is textSize at zoom textRefZoom, doubling with each zoom step in.
  const zoomNow = () => (MB.map ? MB.map.getZoom() : 0);
  const mapScale = st => MB.zoomScale(st.textScale, st.textRefZoom, zoomNow()); // (the same formula as a name label's: js/util.js)
  // The size it shows at now, in px (what the size slider shows and sets, and what it keeps when switching to fixed
  // pixels): scaled, but never beyond MAX_SHOWN, where drawing stops growing.
  const MAX_SHOWN = 2000;
  const shown = st => Math.min((+st.textSize || 14) * mapScale(st), Math.max(MAX_SHOWN, +st.textSize || 14));
  MB.textShownSize = st => Math.round(shown(st));
  // A style change on a text: switching to 'map' keeps the size it shows (from this zoom on); back to 'screen', it
  // keeps the size it shows now; a new size while scaling with the map is the size at this zoom.
  function textSizing(st, patch) {
    const mode = patch.textScale || st.textScale;
    if (patch.textScale && patch.textScale !== st.textScale) {
      if (mode === 'map') patch.textRefZoom = zoomNow();
      else { if (!('textSize' in patch)) patch.textSize = Math.max(1, MB.textShownSize(st)); patch.textRefZoom = null; }
    }
    if ('textSize' in patch && mode === 'map') patch.textRefZoom = zoomNow();
  }

  // Where the text block sits relative to its map point (its anchor), and its scale for 'map' sizing (about the
  // anchor, so the text grows from the point it is pinned to). Too small to read, it is not drawn.
  const ANCHOR_X = { left: ['0', '0%'], center: ['-50%', '50%'], right: ['-100%', '100%'] };
  const ANCHOR_Y = { top: ['0', '0%'], middle: ['-50%', '50%'], bottom: ['-100%', '100%'] };
  MB.textTransform = function (layer) {
    const st = layer.mb.style, ta = layer.pm && layer.pm.textArea;
    if (!ta) return;
    const [hx, ox] = ANCHOR_X[st.textHAnchor || 'center'], [vy, oy] = ANCHOR_Y[st.textVAnchor || 'middle'];
    const px = shown(st), s = px / (+st.textSize || 14), a = MB.normAngle(layer.mb.rotation);
    ta.style.transformOrigin = ox + ' ' + oy;
    /* The box is anchored, turned and scaled about its anchor, and a text lies on the ground: it turns back as the
     * map turns (.mb-ground-angle, css/app.css).
     *
     * The anchoring is the `translate` property rather than part of the transform, because the browser applies
     * translate, then rotate, then transform: the box is moved onto its anchor first, the map's turn and the
     * text's own angle follow about that anchor, and the offset itself is never turned. North-up the box is drawn
     * exactly where it always was. */
    ta.classList.add('mb-ground-angle');
    ta.style.translate = hx + ' ' + vy;
    ta.style.transform = (a ? `rotate(${a}deg)` : '') + (s !== 1 ? ` scale(${s})` : '');
    ta.style.visibility = px < 3 ? 'hidden' : '';
  };
  let zoomHooked = false;
  function rescaleTexts() {
    Object.keys(MB.featureLayers).forEach(id => {
      const f = MB.featureLayers[id];
      if (f.mb && f.mb.type === 'text' && f.mb.style.textScale === 'map') MB.textTransform(f);
    });
  }

  MB.applyTextStyle = function (layer) {
    const st = layer.mb.style;
    const ta = layer.pm && layer.pm.textArea;
    if (!ta) return;
    if (ta.setAttribute) ta.setAttribute('data-mb-text', layer.mb.id); // which text's box this is (tests/e2e; js/testhooks.js)
    const v = k => (st[k] == null ? MB.defaultStyle[k] : st[k]); // texts made before a setting existed get its default
    if (st.textScale === 'map' && st.textRefZoom == null) st.textRefZoom = zoomNow(); // placed while scaling with the map
    if (!zoomHooked && MB.map) { MB.map.on('zoom zoomend', rescaleTexts); zoomHooked = true; }
    ta.style.color = st.textColor;
    ta.style.fontSize = st.textSize + 'px';
    ta.style.lineHeight = '1.2';
    ta.style.background = st.textBgOn ? MB.rgba(st.textBg, v('textBgOpacity')) : 'transparent';
    ta.style.padding = st.textBgOn ? '2px 6px' : '0';
    ta.style.fontFamily = (MB.textFonts[v('textFont')] || MB.textFonts.default)[1];
    const off = +v('textShadowOffset') || 0;
    ta.style.textShadow = v('textShadowOn') ? `${off}px ${off}px ${+v('textShadowBlur') || 0}px ${MB.rgba(v('textShadowColor'), v('textShadowOpacity'))}` : 'none';
    ta.style.borderRadius = '4px';
    ta.style.fontWeight = st.textBold ? '700' : '500';
    ta.style.fontStyle = st.textItalic ? 'italic' : 'normal';
    ta.style.textDecoration = [st.textUnderline && 'underline', st.textStrike && 'line-through'].filter(Boolean).join(' ') || 'none';
    ta.style.textAlign = st.textAlign || 'center';
    MB.textTransform(layer);
    // The box is sized to the style it has now by Geoman's own resize. Only while it is on the map: off it there is
    // no box to size, and Geoman would take the empty box for the text and leave the object blank.
    if (textLive(layer)) { try { layer.pm.setText(layer.pm.getText()); } catch (e) { /* no box yet */ } }
  };

  // Geoman sizes a text box to its scrollHeight/scrollWidth, and then the padding is added again around that
  // (content-box): an empty strip at the bottom of a text with a background. scrollHeight holds both vertical
  // paddings; a text area's scrollWidth holds only the left one (and rounds down: one pixel more, or the text spills
  // into the right padding). Size the content to the text alone.
  if (L.PM && L.PM.Edit && L.PM.Edit.Text && L.PM.Edit.Text.prototype._autoResize) {
    const autoResize = L.PM.Edit.Text.prototype._autoResize;
    L.PM.Edit.Text.prototype._autoResize = function () {
      autoResize.call(this);
      const ta = this.textArea, cs = getComputedStyle(ta);
      if (cs.boxSizing !== 'content-box') return;
      const px = v => parseFloat(v) || 0;
      ta.style.height = Math.max(1, px(ta.style.height) - px(cs.paddingTop) - px(cs.paddingBottom)) + 'px';
      ta.style.width = Math.max(1, px(ta.style.width) - px(cs.paddingLeft) + 1) + 'px';
    };
  }

  /* ---------- rotation ---------- */
  // A text, an image and an icon marker carry how far they are turned (their drawing is rotated in CSS, about its
  // middle); a line, shape or rectangle has no angle of its own — its points are turned instead (js/scaletool.js).
  MB.hasRotation = function (layer) {
    const m = layer && layer.mb;
    if (!m) return false;
    return m.type === 'text' || m.type === 'svg' || (m.type === 'marker' && MB.markerShape(m.style) === 'icon');
  };
  MB.getRotation = function (layer) {
    const m = layer && layer.mb;
    if (!m) return 0;
    if (m.type === 'text') return MB.normAngle(m.rotation);
    if (m.type === 'svg') return MB.normAngle(m.svg && m.svg.rotation);
    if (m.type === 'marker') return MB.markerShape(m.style) === 'icon' ? MB.normAngle(m.style.markerRotation) : 0;
    return 0;
  };
  MB.setRotation = function (layer, deg) {
    const m = layer && layer.mb;
    if (!m) return;
    const a = MB.normAngle(deg);
    if (m.type === 'text') { m.rotation = a; MB.textTransform(layer); }
    else if (m.type === 'svg' && m.svg) { m.svg.rotation = a; MB.refreshSvg(layer); }
    else if (m.type === 'marker' && MB.markerShape(m.style) === 'icon') {
      MB.applyStyle(layer, { markerRotation: a }, { noCommit: true });
      if (!a) delete m.style.markerRotation; // square again: the key goes (an untouched marker keeps its file as it was)
    }
    else return;
    MB.updateTooltip(layer); // its name label and measurements sit around the turned object
  };
  // What can be turned: everything but a circle (round already) and a plain marker (a pin stands upright; an icon
  // marker turns).
  MB.canRotate = layer => !!layer && !!layer.mb && layer.mb.type !== 'circle' && (layer.mb.type !== 'marker' || MB.markerShape(layer.mb.style) === 'icon');

  /* ---------- SVG features ---------- */

  MB.svgPinIcon = function (lib, svg) {
    const w = Math.max(4, +svg.width || 48), h = w / (lib.aspect || 1);
    return L.divIcon({
      className: 'mb-svg-pin',
      // The drawing lies on the ground: its own angle is against north, so it turns back as the map turns
      // (.mb-ground-angle, css/app.css). Its box is centered on the point, so both turns are about that point.
      html: `<img class="mb-ground-angle" src="${lib.dataUrl}" draggable="false" style="width:${w}px;height:${h}px;transform:rotate(${MB.normAngle(svg.rotation)}deg);opacity:${svg.opacity == null ? 1 : svg.opacity}">`,
      iconSize: [w, h], iconAnchor: [w / 2, h / 2]
    });
  };

  // An image lying on the ground, which can be turned. The map lays a picture on its four corners, so the angle the
  // object holds is all it has to say: the corners of its (upright) box are turned about the middle by that angle
  // and the picture is drawn between them (js/mapkit/draw.js).
  MB.GroundImage = L.ImageOverlay.extend({
    drawAngle() { return MB.normAngle(this.mb && this.mb.svg && this.mb.svg.rotation); }
  });

  MB.buildSvgLayer = function (latlng, svg) {
    const lib = MB.state.svgLibrary[svg.svgId];
    if (!lib) return null;
    latlng = L.latLng(latlng);
    if (svg.mode === 'ground') {
      const b = MB.boundsAround(latlng, svg.width, svg.width / (lib.aspect || 1));
      return new MB.GroundImage(lib.dataUrl, b, {
        interactive: true, opacity: svg.opacity == null ? 1 : svg.opacity, pmIgnore: true, className: 'mb-svg-ground'
      });
    }
    return L.marker(latlng, { icon: MB.svgPinIcon(lib, svg), pmIgnore: true, draggable: false });
  };

  MB.svgCenter = function (layer) {
    return layer.getLatLng ? layer.getLatLng() : layer.getBounds().getCenter();
  };

  MB.refreshSvg = function (layer) {
    const svg = layer.mb.svg, lib = MB.state.svgLibrary[svg.svgId];
    if (!lib) return;
    if (svg.mode === 'ground' && layer.setBounds) {
      const c = layer.getBounds().getCenter();
      layer.setBounds(MB.boundsAround(c, svg.width, svg.width / (lib.aspect || 1)));
      layer.setOpacity(svg.opacity == null ? 1 : svg.opacity);
    } else if (layer.setIcon) {
      layer.setIcon(MB.svgPinIcon(lib, svg));
      if (MB.selected === layer && layer.getElement()) L.DomUtil.addClass(layer.getElement(), 'mb-selected');
    }
    MB.updateTooltip(layer); // the name label and a position label sit around the (resized) image
  };

  // Rebuild a feature from its serialized form (needed when an SVG switches pin <-> ground).
  MB.rebuildFeature = function (layer) {
    const d = MB.serializeFeature(layer);
    const wasSelected = MB.selected === layer;
    MB.removeFeature(layer.mb.id, { silent: true });
    const n = MB.restoreFeature(d);
    if (wasSelected && n) MB.selectFeature(n);
    MB.emit('features');
    return n;
  };

  MB.createSvgFeature = function (latlng, svgId, overrides) {
    const lib = MB.state.svgLibrary[svgId];
    if (!lib) return null;
    const d = MB.svgDefaults;
    // a picture scales with the map (its real-world size), placed about a quarter of the view wide
    const raster = lib.kind === 'raster', ll = L.latLng(latlng);
    const mpp = 156543.03392 * Math.cos(ll.lat * Math.PI / 180) / Math.pow(2, MB.map.getZoom());
    const mode = raster ? 'ground' : d.mode;
    const width = raster ? Math.min(320, MB.map.getSize().x / 4) * mpp : (d.mode === 'ground' ? d.widthM : d.widthPx);
    // the default angle is a symbol's (a pinned image): one laid on the ground starts square with the map
    const rotation = mode === 'ground' ? 0 : MB.normAngle(d.rotation);
    const svg = Object.assign({ svgId, mode, rotation, opacity: d.opacity, width }, overrides || {});
    const layer = MB.buildSvgLayer(latlng, svg);
    if (!layer) return null;
    return MB.addFeature(layer, { type: 'svg', svg, name: lib.name.replace(/\.(svg|png|jpe?g|webp|gif)$/i, ''), style: MB.deepClone(MB.currentStyle) });
  };

  // A picture on the ground is drawn by the map itself, with no element of its own to grab, so it is moved by a
  // handle: a small knob at its middle, dragged with MB.edit.gesture (Escape, a lost pointer and an undo mid-drag
  // all end it there).
  function addGroundHandle(layer) {
    removeGroundHandle(layer);
    const h = L.marker(layer.getBounds().getCenter(), {
      draggable: false, pmIgnore: true, zIndexOffset: 2000,
      icon: L.divIcon({ className: 'mb-handle', iconSize: [16, 16], iconAnchor: [8, 8], html: '<span></span>' })
    }).addTo(MB.map);
    const el = h.getElement();
    if (el) {
      el.addEventListener('pointerdown', e => {
        if (MB.isFeatureLocked(layer)) return;
        // where on the knob it was grabbed, so the picture follows the pointer and does not jump to it
        const grab = MB.map.mouseEventToContainerPoint(e).subtract(MB.map.toScreen(h.getLatLng()));
        let was = null;
        MB.edit.gesture(e, {
          holds: () => [layer],
          start() { const b = layer.getBounds(); was = L.latLngBounds(b.getSouthWest(), b.getNorthEast()); },
          move(p) {
            const svg = layer.mb.svg, lib = MB.state.svgLibrary[svg.svgId] || { aspect: 1 };
            const c = MB.map.fromScreen(p.subtract(grab));
            layer.setBounds(MB.boundsAround(c, svg.width, svg.width / (lib.aspect || 1)));
            h.setLatLng(c);
            MB.updateLabel(layer);
            MB.scaler.follow(layer);
          },
          end() { MB.emit('featurechange', layer); MB.commit('move'); },
          cancel(why) {
            if (why === 'history' || !was) return; // the objects were rebuilt: this picture is not the one on the map
            layer.setBounds(was);
            h.setLatLng(layer.getBounds().getCenter());
            MB.updateLabel(layer);
            MB.scaler.follow(layer);
          }
        });
      });
    }
    layer._mbHandle = h;
  }
  function removeGroundHandle(layer) {
    if (layer._mbHandle) { MB.map.removeLayer(layer._mbHandle); layer._mbHandle = null; }
  }

  /* ---------- selection ---------- */

  // Its handles put out again, where its points are now: for a change made behind their back (the rotation field in
  // Properties, the snapping setting). Nothing is selected afresh, so the panel and the keyboard focus stay as they
  // are - a text being written in keeps the caret.
  MB.refreshEdit = function (layer) {
    if (layer && MB.edit.handles && MB.edit.handles.refresh) MB.edit.handles.refresh(layer);
  };

  MB.selectFeature = function (layer) {
    if (!layer || MB.selected === layer) return;
    // an object of a grouped layer: the whole group is selected (geometry.js), not the object alone
    if (MB.groupOf(layer) && MB.layerFeatures(layer.mb.layerId).length > 1) { MB.selectGroup(layer.mb.layerId); return; }
    MB.deselect();
    MB.selected = layer;
    MB.applyZoomDisplay(layer); // an object its zoom rule hides is shown while selected (and can be edited)
    const t = layer.mb.type;
    const moveOnly = MB.tools.current === 'move';
    const editable = !MB.isFeatureLocked(layer) && MB.map.hasLayer(layer);
    if (!editable) { // locked or hidden: selected (its properties shown, read only), never edited, moved or resized
      if (MB.tools.current === 'scale' && MB.isFeatureLocked(layer)) MB.toast('Object is locked: unlock it to resize');
    }
    else if (MB.tools.current === 'scale') MB.scaler.attach(layer); // a box with handles, no vertex editing or dragging
    // A picture on the ground has no element to grab: its own handle moves it (above). Everything else is dragged
    // whole by the Move tool's drag (js/scaletool.js), which needs nothing per object.
    else if (t === 'svg') { if (layer.setBounds) addGroundHandle(layer); }
    // Select: the handles its points are edited by, or the box a text is written in (js/edit/). A stroke of ink has
    // none - it is moved whole and never edited point by point.
    else if (!moveOnly && t !== 'ink' && MB.edit.handles && MB.edit.handles.attach) MB.edit.handles.attach(layer);
    if (editable && moveOnly) MB.scaler.attach(layer, { frame: true }); // what is being moved: its box, as the Scale tool's without handles
    if (layer.setSelected) layer.setSelected(true); // a line, shape or picture: the glow is drawn with it (js/mapkit/draw.js)
    const el = layer.getElement ? layer.getElement() : layer._path;
    if (el) L.DomUtil.addClass(el, 'mb-selected');
    MB.emit('selection', layer);
  };

  MB.deselect = function () {
    MB.scaler.detach();
    const hadMulti = MB.multi && MB.multi.size > 0;
    if (hadMulti) MB.clearMulti(true);
    if (MB.snap) MB.snap.hide();
    const l = MB.selected;
    if (!l) { if (hadMulti) MB.emit('selection', null); return; }
    MB.selected = null;
    if (MB.edit.handles && MB.edit.handles.detach) MB.edit.handles.detach();
    if (l.mb && l.mb.type === 'svg') removeGroundHandle(l);
    if (l.setSelected) l.setSelected(false);
    const el = l.getElement ? l.getElement() : l._path;
    if (el) L.DomUtil.removeClass(el, 'mb-selected');
    MB.emit('selection', null);
  };

  MB.zoomToFeature = function (layer) {
    if (layer.getBounds) {
      const b = layer.getBounds();
      if (b.isValid()) MB.map.fitBounds(b.pad(0.3), { maxZoom: 18 });
    } else if (layer.getLatLng) MB.map.setView(layer.getLatLng(), Math.max(MB.map.getZoom(), 16));
  };

  /* ---------- style clipboard ---------- */

  // What a copied style carries to other objects of its kind: shapes, lines and markers share their border and fill,
  // texts their look (font, size, colors, background, shadow, alignment); the name label's look (not whether it is
  // shown) goes along between objects that have one. Images have no style to copy.
  MB.styleClipboard = null;
  const SHAPE_KEYS = ['color', 'weight', 'opacity', 'dash', 'fill', 'fillColor', 'fillOpacity', 'fillPattern'];
  const TEXT_KEYS = Object.keys(MB.defaultStyle).filter(k => /^text/.test(k));
  const LABEL_KEYS = ['color', 'size', 'bg', 'h', 'v', 'scale'];
  MB.styleKind = type => (type === 'text' ? 'text' : type === 'svg' ? null : 'shape');
  const pick = (o, keys) => { const r = {}; keys.forEach(k => { if (o[k] !== undefined) r[k] = MB.deepClone(o[k]); }); return r; };

  MB.copyStyle = function (layer) {
    const kind = MB.styleKind(layer.mb.type);
    if (!kind) return;
    const st = Object.assign({}, MB.defaultStyle, layer.mb.style);
    const style = pick(st, kind === 'text' ? TEXT_KEYS : SHAPE_KEYS);
    if (kind === 'text') { style.textSize = MB.textShownSize(st); delete style.textRefZoom; } // the size it shows at now
    const lb = MB.labelTypes.includes(layer.mb.type) ? MB.getLabel(layer) : null;
    const label = lb ? pick(lb, LABEL_KEYS) : null; // (no reference zoom: a pasted label starts from the target's zoom)
    if (label) label.size = Math.max(1, Math.round(MB.labelShownPx(lb, zoomNow()))); // the size it shows at now
    MB.styleClipboard = { kind, style, label };
    MB.toast(kind === 'text' ? 'Text style copied' : 'Style copied');
    MB.emit('styleclipboard');
  };
  // Whether the copied style can go on this object (its kind, and not locked).
  MB.canPasteStyle = layer => !!(MB.styleClipboard && layer && layer.mb && MB.styleKind(layer.mb.type) === MB.styleClipboard.kind && !MB.isFeatureLocked(layer));
  // Paste on one object or several (the ones it fits), as one change.
  MB.pasteStyle = function (layers) {
    const cb = MB.styleClipboard;
    if (!cb) return 0;
    const list = [].concat(layers instanceof Set ? Array.from(layers) : layers).filter(MB.canPasteStyle);
    if (!list.length) { MB.toast(cb.kind === 'text' ? 'A text style goes on texts (unlocked)' : 'This style goes on shapes, lines and markers (unlocked)'); return 0; }
    list.forEach(l => {
      MB.applyStyle(l, MB.deepClone(cb.style), { noCommit: true });
      if (cb.label && MB.labelTypes.includes(l.mb.type)) {
        const patch = MB.labelSizing(MB.getLabel(l), MB.deepClone(cb.label), zoomNow()); // a pasted map-scaled label is that size at this zoom
        l.mb.label = Object.assign(MB.getLabel(l), patch);
        if (MB.ui && MB.ui.bindNameTip) MB.ui.bindNameTip(l); else MB.updateLabel(l);
      }
      MB.emit('featurechange', l);
    });
    MB.emit('features'); // the list's color swatches
    MB.commit('paste style');
    if (list.length > 1) MB.toast(`Style pasted on ${list.length} objects`);
    return list.length;
  };

  MB.featureCenter = function (layer) {
    if (layer.getLatLng) return layer.getLatLng();
    if (layer.getBounds) return layer.getBounds().getCenter();
    return null;
  };

  /* ---------- measurements ---------- */

  MB.featureMeasure = function (layer) {
    const t = layer.mb.type, out = {};
    if (t === 'line' || t === 'measure-line') out.length = MB.pathLength(layer.getLatLngs());
    else if (t === 'polygon' || t === 'rectangle' || t === 'measure-area') {
      const ll = layer.getLatLngs();
      out.area = MB.polygonArea(ll);
      out.perimeter = MB.pathLength(ll, true);
    } else if (t === 'circle') {
      const r = layer.getRadius();
      out.radius = r; out.area = Math.PI * r * r; out.perimeter = 2 * Math.PI * r;
    } else if (t === 'svg' && layer.mb.svg.mode === 'ground') {
      const lib = MB.state.svgLibrary[layer.mb.svg.svgId];
      out.width = layer.mb.svg.width;
      out.height = lib ? layer.mb.svg.width / lib.aspect : null;
    }
    return out;
  };

  MB.measureText = function (layer) {
    const m = MB.featureMeasure(layer), parts = [];
    if (m.length != null) parts.push(MB.formatDistance(m.length));
    if (m.radius != null) parts.push('r ' + MB.formatDistance(m.radius));
    if (m.area != null) parts.push(MB.formatArea(m.area));
    return parts.join(' · ');
  };

  /* ---------- measurement labels on the map ----------
   * Each object can show some of the rows of its Properties measurement box on the map (ticked there, stored as
   * mb.showMeasures, e.g. ['area', 'radius']). Ticked rows win over the global "Measurement labels on shapes"
   * setting, which still labels the shapes that have nothing ticked. Measurements show their own results. */

  MB.measureNames = { length: 'Length', perimeter: 'Perimeter', area: 'Area', radius: 'Radius', position: 'Position' };
  // The measurements an object type can show on the map, in the order of the measurement box.
  MB.measureKeys = function (type) {
    if (type === 'line') return ['length', 'position'];
    if (type === 'polygon' || type === 'rectangle') return ['perimeter', 'area', 'position'];
    if (type === 'circle') return ['perimeter', 'area', 'radius', 'position'];
    if (type === 'marker' || type === 'svg') return ['position']; // a text object is a label already
    return [];
  };
  MB.shownMeasures = layer => layer.mb.showMeasures || [];

  MB.setShowMeasure = function (layer, key, on) {
    const keys = MB.shownMeasures(layer).filter(k => k !== key).concat(on ? [key] : []);
    const shown = MB.measureKeys(layer.mb.type).filter(k => keys.includes(k));
    if (shown.length) layer.mb.showMeasures = shown; else delete layer.mb.showMeasures;
    MB.updateTooltip(layer);
    MB.commit('measurement label');
  };

  // The label text: the ticked measurements one per line, or the global summary for a shape with none ticked.
  MB.measureLabelText = function (layer) {
    const keys = MB.shownMeasures(layer);
    if (!keys.length) return layer instanceof L.Path && MB.state.showMeasurements ? MB.measureText(layer) : '';
    const m = MB.featureMeasure(layer);
    return keys.map(k => {
      const v = k === 'area' ? MB.formatArea(m.area) : k === 'position' ? MB.formatLatLng(MB.featureCenter(layer)) : MB.formatDistance(m[k]);
      return `<span class="k">${MB.measureNames[k]}</span> ${v}`;
    }).join('<br>');
  };

  // Where the label sits: inside a shape, under a pin or a fixed-size image; below the name label where that one
  // takes the same place (the middle of a shape, under a point).
  function measureLabelPlace(layer) {
    const m = layer.mb, lb = MB.labelTypes.includes(m.type) && m.name ? MB.getLabel(layer) : null;
    // How tall the name label stands there: its line and its padding and border, the whole of it scaled when it
    // scales with the map (see .mb-name-label).
    const sz = lb ? +lb.size || 12 : 12;
    const nameH = lb && lb.show && lb.h === 'center' ? (sz * 1.35 + 4) * (MB.labelShownPx(lb, zoomNow()) / sz) : 0;
    const point = m.type === 'marker' || (m.type === 'svg' && !layer.setBounds);
    if (point) {
      const under = lb && lb.v === 'bottom' ? nameH + 2 : 0;
      if (m.type === 'marker') return { direction: 'bottom', offset: [0, (MB.markerShape(m.style) === 'pin' ? 32 : MB.markerSize(m.style)) + under] }; // (the icon's tooltip anchor is at its top)
      const lib = MB.state.svgLibrary[m.svg.svgId] || { aspect: 1 };
      return { direction: 'bottom', offset: [0, (+m.svg.width || 48) / (lib.aspect || 1) / 2 + under] };
    }
    if (lb && lb.v === 'middle' && nameH) return { direction: 'bottom', offset: [0, Math.round(nameH / 2) - 3] };
    return { direction: 'center', offset: [0, 0] };
  }
  const isMeasureLabel = tt => !!tt && tt.options.className === 'mb-measure-label';

  MB.updateTooltip = function (layer) {
    MB.updateLabel(layer);
    if (MB.isMeasureType(layer.mb.type)) {
      const mm = MB.featureMeasure(layer);
      const txt = layer.mb.type === 'measure-area'
        ? `<b>${MB.formatArea(mm.area)}</b><br>${MB.formatDistance(mm.perimeter)}`
        : `<b>${MB.formatDistance(mm.length)}</b>`;
      const tt = layer.getTooltip();
      if (tt) {
        tt.setContent(txt);
        if (layer.isTooltipOpen()) { layer.closeTooltip(); layer.openTooltip(); }
      } else {
        layer.bindTooltip(txt, { permanent: true, direction: layer.mb.type === 'measure-area' ? 'center' : 'top', className: 'mb-measure-result', interactive: false });
      }
      updateSegLabels(layer);
      return;
    }
    // One tooltip per object: a measurement label replaces the name tip while it is shown, and gives it back after.
    const txt = MB.measureLabelText(layer), tt = layer.getTooltip();
    if (txt) {
      const place = measureLabelPlace(layer);
      if (isMeasureLabel(tt)) {
        Object.assign(tt.options, place);
        tt.setContent(txt);
        if (layer.isTooltipOpen()) { layer.closeTooltip(); layer.openTooltip(); }
      } else {
        if (tt) layer.unbindTooltip();
        layer.bindTooltip(txt, Object.assign({ permanent: true, className: 'mb-measure-label', interactive: false }, place));
      }
    } else if (isMeasureLabel(tt)) {
      layer.unbindTooltip();
      if (MB.ui && MB.ui.bindNameTip) MB.ui.bindNameTip(layer);
    }
  };

  // Per-segment distance labels for distance measurements (shown when there are 2+ segments).
  function updateSegLabels(layer) {
    if (!layer.mb || layer.mb.type !== 'measure-line') return;
    const g = MB.groups[layer.mb.layerId];
    if (!g) return;
    if (!g.hasLayer(layer)) { removeSegLabels(layer); return; } // off the map (hidden, or its zoom rule): no labels
    layer._mbSeg = layer._mbSeg || [];
    let pts = layer.getLatLngs();
    if (pts.length && !MB.isLatLng(pts[0])) pts = pts[0];
    const needed = pts.length >= 3 ? pts.length - 1 : 0;
    while (layer._mbSeg.length > needed) { const mk = layer._mbSeg.pop(); g.removeLayer(mk); if (MB.map.hasLayer(mk)) MB.map.removeLayer(mk); }
    const color = layer.mb.style.color;
    for (let i = 0; i < needed; i++) {
      const a = pts[i], b = pts[i + 1];
      const mid = L.latLng((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
      const icon = L.divIcon({ className: 'mb-seg-label', html: `<span style="color:${color}">${MB.formatDistance(a.distanceTo(b))}</span>`, iconSize: null });
      if (!layer._mbSeg[i]) {
        const mk = L.marker(mid, { icon, interactive: false, pmIgnore: true, keyboard: false });
        layer._mbSeg[i] = mk;
        g.addLayer(mk);
      } else { layer._mbSeg[i].setLatLng(mid); layer._mbSeg[i].setIcon(icon); }
    }
  }
  function removeSegLabels(layer) {
    const g = layer.mb && MB.groups[layer.mb.layerId];
    (layer._mbSeg || []).forEach(mk => { if (g) g.removeLayer(mk); if (MB.map.hasLayer(mk)) MB.map.removeLayer(mk); });
    layer._mbSeg = [];
    removeLabel(layer);
  }

  /* ---------- on-map name labels ---------- */

  MB.labelTypes = ['marker', 'line', 'polygon', 'rectangle', 'circle', 'svg'];
  // scale: 'screen' (the same size at every zoom) or 'map' (grows and shrinks with the map: size at zoom refZoom).
  MB.defaultLabel = t => ({ show: false, v: (t === 'marker' || t === 'svg') ? 'top' : 'middle', h: 'center', size: 12, color: '#ffffff', bg: true, scale: 'screen' });
  MB.getLabel = layer => Object.assign(MB.defaultLabel(layer.mb.type), layer.mb.label || {});

  // A label takes a click for its object (selecting it, its popup), but not while its object is selected: then a
  // press on it goes through to the object (dragging it, its vertices), as with the Move, Scale and drawing tools
  // (css: .mb-label-held, .mb-move, .mb-scale-tool, .mb-crosshair).
  const heldNow = l => MB.selected === l || !!(MB.multi && MB.multi.has(l));
  const labelClass = l => 'mb-name-label-wrap' + (heldNow(l) ? ' mb-label-held' : '');
  let heldHooked = false;
  function hookHeld() {
    if (heldHooked || !MB.on) return;
    heldHooked = true;
    MB.on('selection', () => Object.keys(MB.featureLayers).forEach(id => {
      const l = MB.featureLayers[id], el = l._mbLabel && l._mbLabel.getElement();
      if (el) el.classList.toggle('mb-label-held', heldNow(l));
    }));
  }

  function removeLabel(layer) {
    scaledLabels.delete(layer);
    const mk = layer._mbLabel;
    if (!mk) return;
    const g = layer.mb && MB.groups[layer.mb.layerId];
    if (g) g.removeLayer(mk);
    if (MB.map.hasLayer(mk)) MB.map.removeLayer(mk);
    layer._mbLabel = null;
  }

  // Where the label sits around its anchor point, and (for a label that scales with the map) what it grows from:
  // the side the object is on, so it grows away from the object, never over it.
  const labelXY = lb => [lb.h === 'left' ? 'calc(-100% - 5px)' : lb.h === 'right' ? '5px' : '-50%',
    lb.v === 'top' ? 'calc(-100% - 5px)' : lb.v === 'bottom' ? '5px' : '-50%'];
  const labelTransform = (lb, s) => `translate(${labelXY(lb).join(',')})` + (s !== 1 ? ` scale(${s})` : '');
  const labelOrigin = lb => (lb.h === 'left' ? '100%' : lb.h === 'right' ? '0%' : '50%') + ' ' + (lb.v === 'top' ? '100%' : lb.v === 'bottom' ? '0%' : '50%');
  // Labels on the map that scale with it: only these are touched on a zoom (which fires over and over on a pinch).
  const scaledLabels = new Set();
  let labelZoomHooked = false;
  function hookLabelZoom() {
    if (labelZoomHooked || !MB.map) return;
    labelZoomHooked = true;
    MB.map.on('zoom zoomend', rescaleLabels);
    MB.map.on('zoomend', () => scaledLabels.forEach(l => { if (isMeasureLabel(l.getTooltip && l.getTooltip())) MB.updateTooltip(l); })); // a measurement label stacks under the new size
  }
  // The scale of each map-scaled label, on the element itself: a new icon per zoom frame would replace it (and lose
  // the press that is pinching).
  function rescaleLabels() {
    const z = zoomNow();
    scaledLabels.forEach(layer => {
      const el = layer._mbLabel && layer._mbLabel.getElement(), span = el && el.firstElementChild;
      if (!span) return;
      const lb = MB.getLabel(layer), px = MB.labelShownPx(lb, z);
      span.style.transform = labelTransform(lb, px / (+lb.size || 12));
      span.style.visibility = px < 3 ? 'hidden' : '';
    });
  }

  // Create / move / remove the name label of an object according to its label settings.
  MB.updateLabel = function (layer) {
    const m = layer.mb;
    if (!m || !MB.labelTypes.includes(m.type)) return;
    const lb = MB.getLabel(layer), g = MB.groups[m.layerId];
    if (!lb.show || !m.name || !shownNow(layer) || !g) { removeLabel(layer); return; }
    if (lb.scale === 'map') {
      if (typeof lb.refZoom !== 'number') { lb.refZoom = zoomNow(); if (m.label) m.label.refZoom = lb.refZoom; } // shown while scaling with the map
      hookLabelZoom();
    }
    // Anchor: a point on the object's bounding box (shapes) or a pixel offset around the icon (markers, fixed-size SVGs).
    let bounds = null, latlng, dx = 0, dy = 0;
    if (m.type === 'circle') bounds = layer.getLatLng().toBounds(layer.getRadius() * 2);
    else if (m.type === 'marker' || (m.type === 'svg' && !layer.setBounds)) bounds = null;
    else bounds = layer.getBounds();
    if (bounds) {
      const c = bounds.getCenter();
      latlng = L.latLng(lb.v === 'top' ? bounds.getNorth() : lb.v === 'bottom' ? bounds.getSouth() : c.lat,
        lb.h === 'left' ? bounds.getWest() : lb.h === 'right' ? bounds.getEast() : c.lng);
    } else {
      latlng = layer.getLatLng();
      let box = MB.markerBox(m.style); // its pin or shape
      if (m.type === 'svg') {
        const lib = MB.state.svgLibrary[m.svg.svgId] || { aspect: 1 };
        const w = +m.svg.width || 48, h = w / (lib.aspect || 1);
        box = { l: -w / 2, r: w / 2, t: -h / 2, b: h / 2 };
      }
      dx = lb.h === 'left' ? box.l : lb.h === 'right' ? box.r : (box.l + box.r) / 2;
      dy = lb.v === 'top' ? box.t : lb.v === 'bottom' ? box.b : (box.t + box.b) / 2;
    }
    // Its size: as set, or scaled about its anchor when it scales with the map (too small to read, it is not drawn).
    const size = +lb.size || 12, px = MB.labelShownPx(lb, zoomNow());
    const color = /^#[0-9a-f]{3,8}$/i.test(lb.color) ? lb.color : MB.defaultLabel(m.type).color; // (a project file's own value, written into a style attribute)
    const css = `left:${dx}px;top:${dy}px;transform:${labelTransform(lb, px / size)};transform-origin:${labelOrigin(lb)};` +
      `font-size:${size}px;color:${color};` + (px < 3 ? 'visibility:hidden;' : '') +
      (lb.bg ? '' : 'background:transparent;border-color:transparent;text-shadow:0 0 3px #000,0 0 2px #000,0 0 1px #000;');
    hookHeld();
    const icon = L.divIcon({ className: labelClass(layer), html: `<span class="mb-name-label" style="${css}">${MB.escapeHtml(m.name)}</span>`, iconSize: [0, 0] });
    if (layer._mbLabel) {
      layer._mbLabel.setLatLng(latlng);
      layer._mbLabel.setIcon(icon);
      if (!g.hasLayer(layer._mbLabel)) g.addLayer(layer._mbLabel);
    } else {
      layer._mbLabel = L.marker(latlng, { icon, keyboard: false, pmIgnore: true, zIndexOffset: 500, bubblingMouseEvents: true }); // (the map has its clicks too while drawing: a point can go there)
      layer._mbLabel.on('click contextmenu', e => layer.fire(e.type, e)); // the name is its object: a click on it is a click on the object
      g.addLayer(layer._mbLabel);
    }
    if (lb.scale === 'map') scaledLabels.add(layer); else scaledLabels.delete(layer);
  };

  MB.setLabel = function (layer, patch) {
    patch = MB.labelSizing(MB.getLabel(layer), Object.assign({}, patch || {}), zoomNow());
    layer.mb.label = Object.assign(MB.getLabel(layer), patch);
    if (MB.ui && MB.ui.bindNameTip) MB.ui.bindNameTip(layer); else MB.updateLabel(layer);
    MB.commitDebounced('label');
  };
  MB.updateSegLabels = updateSegLabels;

  MB.refreshAllTooltips = function () {
    Object.keys(MB.featureLayers).forEach(id => MB.updateTooltip(MB.featureLayers[id]));
  };

  /* ---------- (de)serialization ---------- */

  function toArr(ll) {
    if (MB.isLatLng(ll)) return [+ll.lat.toFixed(7), +ll.lng.toFixed(7)];
    return ll.map(toArr);
  }
  function fromArr(a) {
    if (Array.isArray(a) && typeof a[0] === 'number') return L.latLng(a[0], a[1]);
    return a.map(fromArr);
  }
  function flattenLatLngs(ll) {
    if (MB.isLatLng(ll)) return [ll];
    return ll.reduce((acc, x) => acc.concat(flattenLatLngs(x)), []);
  }

  MB.serializeFeature = function (layer) {
    const m = layer.mb;
    const d = { id: m.id, layerId: m.layerId, type: m.type, name: m.name, style: MB.deepClone(m.style) };
    if (m.visible === false) d.visible = false;
    if (m.locked) d.locked = true;
    if (m.rotation) d.rotation = m.rotation; // a turned text (an image keeps its angle in mb.svg)
    if (m.label) d.label = MB.deepClone(m.label);
    if (m.zoom) d.zoom = MB.deepClone(m.zoom);
    if (m.showMeasures) d.showMeasures = m.showMeasures.slice();
    if (m.attrs && Object.keys(m.attrs).length) d.attrs = MB.deepClone(m.attrs);
    switch (m.type) {
      case 'marker': d.latlng = toArr(layer.getLatLng()); break;
      case 'text':
        d.latlng = toArr(layer.getLatLng());
        d.text = MB.features.textOf(layer); // the box while it is on the map, the model otherwise (never an empty box's nothing)
        break;
      case 'line': case 'polygon': case 'rectangle': case 'measure-line': case 'measure-area': case 'ink': d.latlngs = toArr(layer.getLatLngs()); break;
      case 'circle': d.latlng = toArr(layer.getLatLng()); d.radius = layer.getRadius(); break;
      case 'svg': d.svg = MB.deepClone(m.svg); d.latlng = toArr(MB.svgCenter(layer)); break;
    }
    return d;
  };

  MB.restoreFeature = function (d) {
    const st = MB.toLeafletStyle(d.style);
    let layer = null;
    switch (d.type) {
      case 'marker': layer = L.marker(fromArr(d.latlng), { icon: MB.markerIcon(d.style) }); break;
      case 'text': layer = L.marker(fromArr(d.latlng), { textMarker: true, text: d.text || '' }); break;
      case 'line': case 'measure-line': layer = L.polyline(fromArr(d.latlngs), st); break;
      case 'ink': layer = L.polyline(fromArr(d.latlngs), Object.assign(st, { fill: false, className: 'mb-ink mb-ink-' + ((d.style && d.style.ink) || 'pen') })); break; // (ink.js)
      case 'polygon': case 'measure-area': layer = L.polygon(fromArr(d.latlngs), st); break;
      case 'rectangle': {
        // A turned rectangle (the drawing tool's three-point mode) is kept corner by corner: its bounding box would
        // straighten it on every undo, reload, duplicate or import. An upright one takes the box, as it always has.
        const all = flattenLatLngs(fromArr(d.latlngs));
        const ring = MB.rectRing(all); // the corners to keep, or null for the box
        layer = L.rectangle(L.latLngBounds(all), st);
        if (ring) {
          layer.setLatLngs(ring.map(p => L.latLng(p.lat, p.lng)));
          if (layer.pm) layer.pm._setAngle(MB.ringAngle(ring)); // so dragging a corner keeps it rectangular
        }
        break;
      }
      case 'circle': layer = L.circle(fromArr(d.latlng), Object.assign({ radius: d.radius }, st)); break;
      case 'svg': layer = MB.buildSvgLayer(fromArr(d.latlng), d.svg); break;
    }
    if (!layer) return null;
    return MB.addFeature(layer, d);
  };

  MB.clearAll = function () {
    MB.deselect();
    // (a text box being written in goes with the objects: removeFeature forgets the draft it was)
    Object.keys(MB.featureLayers).forEach(id => MB.removeFeature(id, { silent: true }));
    Object.keys(MB.groups).forEach(id => { MB.map.removeLayer(MB.groups[id]); delete MB.groups[id]; });
    MB.state.layers = [];
    MB.state.activeLayerId = null;
  };
})(window.MB);
