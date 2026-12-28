'use strict';
// Text objects keep what they say: the box they live in is Geoman's and only exists on the map, so a text on a
// hidden layer is read from the model (js/features.js), a text box just placed is no part of the project until it
// holds something, pending typing is committed before anything saves or closes, and an empty box is only deleted
// when the user emptied it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ---------------------------------------------------------------- a map with the project modules on it
 * Leaflet and Geoman as much as texts need: a marker whose text lives in a textarea that Geoman fills from the
 * layer's options when the layer first reaches the map, and empties into the options on every resize (exactly what
 * vendor/geoman does, and what used to leave a hidden layer's texts blank). */
function classList(start) {
  const set = new Set(start || []);
  return { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c), toggle: () => {} };
}
function app() {
  // The page's keyboard focus, as a browser moves it: focusing an element blurs the one that had it. Nothing focused
  // means the body has it, and focusing the body is how a browser answers element.focus() on something unfocusable.
  const kbd = { el: null, window: true };
  function focusEl(el) {
    if (kbd.el === el) return;
    const before = kbd.el;
    kbd.el = el;
    if (before && before.dispatch) before.dispatch('blur');
    if (el && el.dispatch) el.dispatch('focus');
  }
  const body = { tagName: 'BODY', focus() { focusEl(null); } };
  // a control of the panels (a Properties button or field): something else on the page that takes the keyboard
  const panelControl = { tagName: 'BUTTON', handlers: {}, addEventListener() {}, dispatch() {}, focus() { focusEl(panelControl); } };

  class Evented {
    constructor() { this._ev = {}; }
    on(types, fn, ctx) { String(types).split(' ').forEach(t => (this._ev[t] = this._ev[t] || []).push({ fn, ctx })); return this; }
    off(types, fn) { String(types).split(' ').forEach(t => { this._ev[t] = (this._ev[t] || []).filter(h => fn && h.fn !== fn); }); return this; }
    once(types, fn, ctx) { const h = (...a) => { this.off(types, h); fn.apply(ctx || this, a); }; return this.on(types, h, ctx); }
    fire(type, data) { (this._ev[type] || []).slice().forEach(h => h.fn.call(h.ctx || this, Object.assign({ type, target: this }, data))); return this; }
    // tooltips (an object's name tip and its measurement label), as much as the project modules touch
    getTooltip() { return this._tip || null; }
    bindTooltip(content, options) { this._tip = { content, options: options || {}, setContent(c) { this.content = c; } }; return this; }
    unbindTooltip() { this._tip = null; return this; }
    isTooltipOpen() { return false; }
    openTooltip() { return this; }
    closeTooltip() { return this; }
  }
  // A textarea, as much of one as the box needs: its value, and listeners that events can be sent to.
  const caret = { box: null, answer: x => ({ startContainer: caret.box, startOffset: x }) }; // (in the last box made)
  function textAreaEl() {
    const ta = caret.box = {
      value: '', readOnly: true, style: {}, tagName: 'TEXTAREA', classList: classList(['pm-textarea']),
      handlers: {},
      addEventListener(t, fn) { (ta.handlers[t] = ta.handlers[t] || []).push(fn); },
      removeEventListener(t, fn) { ta.handlers[t] = (ta.handlers[t] || []).filter(f => f !== fn); },
      dispatch(t, extra) {
        const e = Object.assign({ type: t, target: ta, button: 0, stopPropagation() {}, preventDefault() {} }, extra || {});
        (ta.handlers[t] || []).slice().forEach(fn => fn(e));
        return e;
      },
      focus() { focusEl(ta); }, blur() { if (kbd.el === ta) focusEl(null); }, select() {},
      setSelectionRange(a, b) { ta.selectionStart = a; ta.selectionEnd = b; },
      contains: n => n === ta,
      selectionStart: 0, selectionEnd: 0
    };
    return ta;
  }
  // The box the map draws for a text (js/mapkit/html.js: a textarea, and the `pm` that reads and writes it), with
  // the real editor put on it - js/edit/text.js is loaded into this sandbox below and handed the box, so what these
  // cases drive is the app's own writing and not a stand-in for it: enable, disable, focus, blur, and the three
  // events the box tells the app about itself in.
  class TextBox {
    constructor(layer) { this._layer = layer; this.textArea = null; }
    _initTextMarker() {
      this.textArea = textAreaEl();
      this.textArea.classList.add('pm-disabled');
      this._layer.once('add', () => this._createTextMarker()); // filled the first time it reaches the map
    }
    _createTextMarker() { if (this._layer.options.text) this.setText(this._layer.options.text); }
    getText() { return this.textArea.value; }
    setText(v) { if (v !== undefined) this.textArea.value = v == null ? '' : String(v); return this; }
    // what the user does with the keyboard in the box: typing in it (the browser's own input event)
    type(v) { this.textArea.value = v; this.textArea.dispatch('input'); }
  }
  class Marker extends Evented {
    constructor(latlng, options) {
      super();
      this._latlng = latlng; this.options = Object.assign({}, options); this._icon = null; this._map = null;
      if (this.options.textMarker) { this.pm = new TextBox(this); this.pm._initTextMarker(); MB.edit.text.attach(this); }
    }
    getLatLng() { return this._latlng; }
    setLatLng(ll) { this._latlng = ll; return this; }
    getElement() { return this._icon; }
    setIcon(icon) { this.options.icon = icon; return this; }
    onAdd() { this._icon = { style: {}, classList: classList(), tabIndex: 0 }; }
    onRemove() { this._icon = null; }
    addTo(map) { map.addLayer(this); return this; }
  }
  class Group extends Evented {
    constructor() { super(); this.layers = new Set(); this.options = {}; this._map = null; }
    addTo(map) { map.addLayer(this); return this; }
    onAdd(map) { this.layers.forEach(l => map.addLayer(l)); }
    onRemove(map) { this.layers.forEach(l => map.removeLayer(l)); }
    addLayer(l) { this.layers.add(l); if (this._map) this._map.addLayer(l); return this; }
    removeLayer(l) { this.layers.delete(l); if (this._map) this._map.removeLayer(l); return this; }
    hasLayer(l) { return this.layers.has(l); }
    eachLayer(fn) { this.layers.forEach(fn); return this; }
  }
  class Map extends Evented {
    constructor() { super(); this._on = new Set(); }
    hasLayer(l) { return this._on.has(l); }
    addLayer(l) { if (this._on.has(l)) return this; this._on.add(l); l._map = this; if (l.onAdd) l.onAdd(this); l.fire('add'); return this; }
    removeLayer(l) {
      if (!this._on.has(l)) return this;
      this._on.delete(l);
      if (l.onRemove) l.onRemove(this);
      l._map = null;
      if (l.pm && l.pm.textArea && kbd.el === l.pm.textArea) focusEl(null); // its box leaves the page with it
      l.fire('remove');
      return this;
    }
    getZoom() { return 12; }
    getSize() { return { x: 800, y: 600 }; }
    getCenter() { return { lat: 1, lng: 2 }; }
    setView() { return this; }
    getPane() { return { appendChild() {} }; }
    getContainer() { return { classList: classList(), appendChild() {} }; }
  }
  const L = {
    marker: (ll, o) => new Marker(ll, o),
    featureGroup: () => new Group(),
    latLng: (a, b) => (b === undefined ? { lat: a.lat, lng: a.lng } : { lat: a, lng: b }),
    latLngBounds: () => ({ isValid: () => false }),
    divIcon: o => ({ options: o }),
    point: (x, y) => ({ x, y }),
    polyline: () => new Evented(), polygon: () => new Evented(), rectangle: () => new Evented(), circle: () => new Evented(),
    Path: class Path {},
    ImageOverlay: Object.assign(function () {}, { extend: () => class {}, prototype: { _reset() {}, _animateZoom() {} } }),
    DomUtil: { addClass() {}, removeClass() {} },
    DomEvent: { stop() {}, stopPropagation() {}, on: (el, type, fn) => el.addEventListener(type, fn), off: (el, type, fn) => el.removeEventListener(type, fn) },
    Marker, Util: { falseFn: () => false }
  };
  const heard = {}; // what the page's own window listens for
  const ctx = {
    window: { addEventListener(t, fn) { (heard[t] = heard[t] || []).push(fn); }, removeEventListener() {} }, L, console: { warn() {}, log() {}, error() {} }, Math, Date,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    document: {
      get activeElement() { return kbd.el; },
      hasFocus: () => kbd.window,
      createElement: () => ({ style: {}, classList: classList(), appendChild() {} }),
      // where in the words a point on the page is, as the browser answers it (the x of the click here)
      caretRangeFromPoint: x => caret.answer(x)
    }
  };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/edit/core.js', 'js/edit/text.js', 'js/features.js', 'js/project.js']) vm.runInContext(read(f), ctx, { filename: f });
  const MB = ctx.window.MB;
  const saves = [], toasts = [];
  MB.APP = { name: 'GenGIS', version: 'test' };
  MB.settings = { providers: [], dataServices: [], keys: {} };
  MB.saveSettings = () => {};
  MB.getProvider = () => null;
  MB.dataCatalog = [];
  MB.autosave = kind => saves.push(kind || 'change'); // (js/storage.js in the app)
  MB.toast = msg => toasts.push(msg);
  MB.map = new Map();
  MB.multi = new Set();
  // the Text tool as js/tools.js has it, with what its pm:create handler calls stubbed out
  MB.tools = {
    current: 'text', picks: t => t === 'select', set() {}, refreshDraw() {},
    shapes: { marker: 'Marker', text: 'Text', line: 'Line', polygon: 'Polygon', rectangle: 'Rectangle', circle: 'Circle' }
  };
  MB.rectDraw = { pending: null };
  MB.drawDrag = { g: null }; // (a finger's drag: nothing is being dragged out here)
  MB.noteAdded = () => false;
  MB.ui = {};
  MB.scaler = { follow() {}, place() {}, attach() {}, detach() {} };
  MB.snap = { show() {}, hide() {} };
  // The rest of the editor (js/edit/text.js is already there, loaded with the modules): nothing is dragged here, and
  // selecting a text is what opens its box for writing, which is what the handles do for one (js/edit/handles.js).
  Object.assign(MB.edit, {
    busy: () => false,
    snap: { last: null },
    handles: { attach: l => { if (l.pm && l.pm.enable) l.pm.enable(); }, detach() {}, refresh() {} }
  });
  MB.data = null;
  MB.groupOf = () => null;
  MB.dropFromSelection = () => {};
  MB.clearMulti = () => {};
  MB.selectGroup = () => {};
  MB.toggleMulti = () => {};
  MB.createLayer('Layer 1');
  MB.resetHistory();
  saves.length = 0; // (the first step of history schedules a save of its own)
  // js/tools.js's own MB.tools.created: what makes an object of the project out of what a drawing tool drew.
  const created = read('js/tools.js').match(/\n    created\(type, layer, info\) \{[\s\S]*?\n    \},/)[0];
  ctx.MB = MB;
  vm.runInContext('Object.assign(MB.tools, {' + created + '});', ctx, { filename: 'js/tools.js (created)' });

  // The Text tool placing a box, in the app's own order (js/edit/draw.js): the marker is handed over as the object
  // it is, and the box it is drawn with is asked for the keyboard the moment it is there, so the app does hear that
  // first focus of a new box. (The drawing plugin focused its box before it said the text existed, so that focus
  // was never heard at all - which is why an empty box remembers nothing: js/features.js, textWentIn.)
  const placeText = () => {
    const layer = L.marker(L.latLng(1, 2), { textMarker: true, text: '' });
    MB.groups[MB.activeLayer().id].addLayer(layer);
    MB.tools.created('text', layer);
    layer.pm.enable();
    layer.pm.focus();
    return layer;
  };
  return {
    MB, L, saves, toasts, placeText,
    windowHears: (t, e) => (heard[t] || []).forEach(fn => fn(e)),
    windowFocused: v => { kbd.window = v; },
    caretAnswers: fn => { caret.answer = fn; }, // what the browser says of a point on the page
    focusPanel: () => panelControl.focus(), // the keyboard moved to a Properties control
    labels: () => Array.from(MB.history.undo, h => h.label),
    history: () => Array.from(MB.history.undo, h => h.json), // every step as it was saved
    textsOf: p => Array.from(p.features).filter(f => f.type === 'text').map(f => f.text)
  };
}

/* ---------------------------------------------------------------- the helper */

test('a text is read from its box only while it is on the map, from the model otherwise', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Hello world', style: MB.deepClone(MB.currentStyle) });
  assert.equal(MB.features.textOf(text), 'Hello world');
  assert.equal(text.pm.getText(), 'Hello world', 'on a shown layer Geoman filled the box');

  MB.setLayerVisible(MB.activeLayer().id, false);
  assert.equal(MB.map.hasLayer(text), false, 'a hidden layer\'s objects are off the map');
  assert.equal(MB.features.textOf(text), 'Hello world', 'the model answers while there is no box on the map');
  assert.equal(MB.features.textOf(null), '', 'nothing is no text');

  // the box is the answer while it is on the map: what the user has typed, before any commit
  MB.setLayerVisible(MB.activeLayer().id, true);
  text.pm.type('Typed');
  assert.equal(MB.features.textOf(text), 'Typed');
});

/* ---------------------------------------------------------------- M1: a rebuild with the layer hidden */

test('a text on a hidden layer keeps its words through a save and a rebuild (and through applyTextStyle)', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Hello world', style: MB.deepClone(MB.currentStyle) });
  MB.setLayerVisible(MB.activeLayer().id, false);

  // what the app does on every rebuild: the style is applied again to each object
  MB.applyTextStyle(text);
  assert.equal(text.mb.text, 'Hello world', 'styling a text that is off the map must not empty the model');
  assert.equal(MB.serializeFeature(text).text, 'Hello world', 'nor what is saved of it');

  // saved, and opened again twice over (a reload, then another)
  let p = MB.serializeProject();
  assert.deepEqual(a.textsOf(p), ['Hello world']);
  MB.loadProject(p);
  p = MB.serializeProject();
  assert.deepEqual(a.textsOf(p), ['Hello world'], 'still there after a second rebuild');
  MB.loadProject(p);

  // and showing the layer puts the words back on the map
  const again = MB.featureLayers[Object.keys(MB.featureLayers)[0]];
  assert.equal(again.pm.getText(), '', 'off the map, Geoman has not filled the box yet');
  MB.setLayerVisible(MB.activeLayer().id, true);
  assert.equal(again.pm.getText(), 'Hello world', 'shown: the box says what the text holds');
  assert.equal(MB.features.textOf(again), 'Hello world');
});

test('a hidden text survives undo, redo and a duplicate of its layer', () => {
  const a = app();
  const { MB } = a;
  MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Keep me', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  MB.setLayerVisible(MB.activeLayer().id, false);
  MB.restoreFeature({ type: 'marker', latlng: [3, 4], style: MB.deepClone(MB.currentStyle) });
  MB.commit('add marker');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Keep me'], 'the undo did not blank the hidden text');
  MB.redo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Keep me']);
  const copy = MB.duplicateLayer(MB.activeLayer().id);
  assert.deepEqual(a.textsOf(MB.serializeProject()).sort(), ['Keep me', 'Keep me'], 'the copy holds the words too');
  assert.equal(MB.layerFeatureCount(copy.id), 2);
});

test('a text an object-level or zoom rule hides is serialized from the model too', () => {
  const a = app();
  const { MB } = a;
  const hidden = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Unseen', visible: false, style: MB.deepClone(MB.currentStyle) });
  assert.equal(MB.map.hasLayer(hidden), false);
  assert.equal(MB.serializeFeature(hidden).text, 'Unseen');
  const zoomed = MB.restoreFeature({ type: 'text', latlng: [3, 4], text: 'Far out', zoom: { on: true, op: '>', level: 18 }, style: MB.deepClone(MB.currentStyle) });
  assert.equal(MB.map.hasLayer(zoomed), false, 'the zoom rule keeps it off the map at this zoom');
  assert.equal(MB.serializeFeature(zoomed).text, 'Far out');
});

/* ---------------------------------------------------------------- M3/M4: a text being written */

test('a text box just placed is no part of the project: nothing saved, no undo step', () => {
  const a = app();
  const { MB } = a;
  const before = a.labels().length;
  const text = a.placeText();
  assert.equal(MB.features.isDraft(text), true);
  assert.deepEqual(a.textsOf(MB.serializeProject()), [], 'an empty new box is left out of the project');
  assert.equal(a.labels().length, before, 'and takes no undo step');
  assert.deepEqual(a.saves, [], 'nothing to save');
});

test('placing a text and writing in it is one undo step: one undo removes it, redo brings back its words', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('H');
  text.pm.type('Hi there');
  MB.commitDebounced.flush(); // the trailing commit of the typing
  assert.deepEqual(a.labels().slice(-1), ['text']);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Hi there']);
  assert.equal(MB.features.isDraft(text), false, 'it holds something now: part of the project');

  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), [], 'one undo took the whole text away');
  assert.equal(Object.keys(MB.featureLayers).length, 0);
  MB.redo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Hi there'], 'and redo brings it back with its words');
});

test('the box of a text the Text tool placed is open and has the keyboard, and closes when the keyboard leaves it', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  assert.equal(text.pm.enabled(), true, 'the box can be written in the moment the text is there');
  assert.equal(text.pm.hasFocus(), true, 'and it has the keyboard, so what is typed next goes into it');
  text.pm.type('Here');
  MB.commitDebounced.flush();

  // Nobody picked it: the keyboard leaving the box leaves a plain box behind. (An open box takes every press that
  // lands in it, so one left open would swallow the click that places the next text: tests/e2e/text.spec.js.)
  text.pm.blur();
  assert.equal(text.pm.enabled(), false, 'the box of a text nobody picked is closed again');

  // and the box of the picked text stays open, so clicking back into it is writing in it again
  MB.selected = text;
  text.pm.enable();
  text.pm.focus();
  text.pm.blur();
  assert.equal(text.pm.enabled(), true, 'the picked text keeps a box that can be written in');
});

test('another window in front leaves the box of a text just placed open for what is typed next', () => {
  const a = app();
  const text = a.placeText();
  text.pm.type('Hel');
  // what a window losing the keyboard does: the box hears a blur, and is still the page's active element
  text.pm.textArea.dispatch('blur');
  assert.equal(text.pm.enabled(), true, 'the box is still open');
  assert.equal(text.pm.hasFocus(), true, 'and the keyboard is still its own when the window is back');
  text.pm.textArea.dispatch('focus');
  text.pm.type('Hello');
  text.pm.blur(); // left for good
  assert.equal(text.pm.enabled(), false);
  assert.deepEqual(a.textsOf(a.MB.serializeProject()), ['Hello']);
});

test('the browser\'s menu is let through to the words being written, and to nothing else', () => {
  const a = app();
  const text = a.MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Copy me', style: a.MB.deepClone(a.MB.currentStyle) });
  const ta = text.pm.textArea;
  const menuOn = target => { let kept = false; a.windowHears('contextmenu', { target, stopPropagation() { kept = true; } }); return kept; };
  assert.equal(menuOn(ta), false, 'a box that is only read: the object\'s menu');
  a.MB.selectFeature(text);
  assert.equal(menuOn(ta), false, 'picked, and nobody writing in it: still the object\'s');
  let prevented = false;
  ta.dispatch('mousedown', { button: 2, preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'and the press puts no caret in on the way');
  text.pm.focus();
  assert.equal(menuOn(ta), true, 'written in: the event never reaches the map, which would prevent it');
  assert.equal(menuOn({ tagName: 'DIV' }), false);
});

test('an empty box waits while another window is in front, and is decided when it is really left', () => {
  // a text just placed
  let a = app(), text = a.placeText();
  const away = t => t.pm.textArea.dispatch('blur'), back = t => t.pm.textArea.dispatch('focus');
  away(text);
  assert.equal(a.MB.featureLayers[text.mb.id], text, 'the box is still there');
  assert.equal(a.MB.features.isDraft(text), true);
  back(text);
  text.pm.type('Copied');
  text.pm.blur();
  assert.deepEqual(a.textsOf(a.MB.serializeProject()), ['Copied'], 'and takes the words the user came back with');

  a = app(); text = a.placeText();
  away(text); back(text);
  text.pm.blur();
  assert.equal(a.MB.featureLayers[text.mb.id], undefined, 'left empty, it goes without a trace as before');
  assert.equal(a.labels().length, 1);

  // a text emptied to be written anew
  a = app(); text = a.placeText();
  text.pm.type('Old');
  a.MB.commitDebounced.flush();
  text.pm.type('');
  away(text);
  assert.equal(a.MB.featureLayers[text.mb.id], text, 'an emptied one waits as well');
  assert.deepEqual(a.toasts, []);
  back(text);
  text.pm.blur();
  assert.equal(a.MB.featureLayers[text.mb.id], undefined);
  assert.match(a.toasts.join(' '), /Undo brings it back/, 'and is a deletion once it is left');
});

test('a layer hidden while another window is in front takes the empty box on it along', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText(), ta = text.pm.textArea;
  ta.dispatch('blur');
  ta.handlers.blur = []; // the browser announces no blur while the page has not got the keyboard
  MB.setLayerVisible(MB.activeLayer().id, false);
  assert.equal(MB.featureLayers[text.mb.id], undefined);
  assert.equal(MB.features.draft(), null);
});

test('picking a text opens its box and leaves the keyboard where it was', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Hello', style: MB.deepClone(MB.currentStyle) });
  MB.selectFeature(text); // the Layers list, a search, the attribute table, Ctrl+D: every one of them comes here
  assert.equal(text.pm.enabled(), true, 'its box can be written in');
  assert.equal(text.pm.hasFocus(), false, 'and Backspace is still the object\'s, and L the Line tool');
  text.pm.focus(); // "Edit text" and the Text tool ask for it by themselves
  assert.equal(text.pm.hasFocus(), true);
});

test('the caret goes into a box that is only being read at the release, and only from a plain click', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Pick a place', style: MB.deepClone(MB.currentStyle) });
  const ta = text.pm.textArea;
  // A press and the click it ends with, as the page sends them: the press is what says the box owes a caret, because
  // it is also what picks the text and opens its box (js/edit/text.js).
  const click = extra => {
    ta.dispatch('mousedown', Object.assign({ clientX: 5, clientY: 0 }, extra || {}));
    return ta.dispatch('click', Object.assign({ clientX: 5, clientY: 0 }, extra || {}));
  };

  // Held keys and other buttons leave the keyboard where it was: a Shift-click or a Ctrl-click adds the text to the
  // selection, and Delete then has to reach the objects and not the box.
  click({ shiftKey: true });
  assert.equal(text.pm.hasFocus(), false, 'Shift and a click: the keyboard stays with the map');
  click({ ctrlKey: true });
  assert.equal(text.pm.hasFocus(), false, 'and Ctrl and a click too');
  click({ button: 2 });
  assert.equal(text.pm.hasFocus(), false, 'and another button is no click at all');

  // Nor does the click a drag of the map leaves behind: the press that began on the text panned it.
  MB.map.dragging = { moved: () => true };
  click();
  assert.equal(text.pm.hasFocus(), false, 'the click a pan leaves behind puts no caret in');
  MB.map.dragging = { moved: () => false };

  // A plain click: the caret goes in, where it was clicked (the press itself was the object's - js/mapkit/html.js
  // prevents it, so no selection is dragged through the words).
  click({ clientX: 4 });
  assert.equal(text.pm.hasFocus(), true, 'the box has the keyboard');
  assert.deepEqual([ta.selectionStart, ta.selectionEnd], [4, 4], 'and the caret is where the words were clicked');
  assert.equal(ta.readOnly, true, 'the box itself is still only being read: picking the text is what opens it');

  // and under Select the click picks the text, which opens its box and leaves the keyboard alone: the same click
  // then puts the caret where the words were clicked, and writing starts there in one go
  text.pm.blur();
  ta.dispatch('mousedown', { clientX: 3, clientY: 0 });
  MB.edit.handles.attach(text); // (what picking it does: js/edit/handles.js opens the box)
  assert.equal(text.pm.enabled(), true);
  assert.equal(text.pm.hasFocus(), false);
  ta.dispatch('click', { clientX: 3, clientY: 0 });
  assert.equal(text.pm.hasFocus(), true);
  assert.deepEqual([ta.selectionStart, ta.selectionEnd], [3, 3], 'the caret is where the words were clicked');

  // a click inside a box the press found open is the browser's own: it put the caret in, and nothing here moves it
  ta.selectionStart = ta.selectionEnd = 2;
  click({ clientX: 9 });
  assert.deepEqual([ta.selectionStart, ta.selectionEnd], [2, 2], 'the caret is left where the browser put it');
});

test('a browser that names the element around the box says nothing about the caret: it stays where it was', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Pick a place', style: MB.deepClone(MB.currentStyle) });
  const ta = text.pm.textArea;
  const click = () => {
    ta.selectionStart = ta.selectionEnd = 12; // the end of the words, where the caret was last
    ta.dispatch('mousedown', { clientX: 5, clientY: 0 });
    ta.dispatch('click', { clientX: 5, clientY: 0 });
    return ta.selectionStart;
  };
  a.caretAnswers(() => ({ startContainer: { tagName: 'DIV' }, startOffset: 0 }));
  assert.equal(click(), 12, 'offset 0 of the element around it is not the start of the words');
  assert.equal(text.pm.hasFocus(), true, 'and the box has the keyboard all the same');
  a.caretAnswers(() => null);
  assert.equal(click(), 12, 'no answer at all is the same');
  a.caretAnswers(x => ({ startContainer: ta, startOffset: x }));
  assert.equal(click(), 5, 'an answer in the box is where the caret goes');
});

test('a text reaching the map is filled from the model and styled again', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Shown again', style: MB.deepClone(MB.currentStyle) });
  const styled = [];
  const was = MB.applyTextStyle;
  MB.applyTextStyle = l => { styled.push(l); return was(l); };
  // A text hidden when the project was opened has no box at all until its layer is shown - the box is the element's -
  // so the styling it was given then reached nothing, and the box the map draws now has to be given it again.
  MB.setLayerVisible(MB.activeLayer().id, false);
  styled.length = 0;
  MB.setLayerVisible(MB.activeLayer().id, true);
  assert.deepEqual(styled, [text], 'the box it is drawn with now is styled');
  assert.equal(text.pm.getText(), 'Shown again', 'and says what the text says');
});

test('a text removed while its box has the keyboard says nothing on its way out', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Taken away', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  const steps = a.labels().length;
  text.pm.enable();
  text.pm.focus();
  // The box is blurred as its element leaves the page. That blur is the removal's doing, not the user leaving the
  // box, so nothing is saved for it and nothing is said.
  MB.removeFeature(text.mb.id);
  assert.equal(MB.featureLayers[text.mb.id], undefined, 'gone');
  assert.deepEqual(a.labels().slice(steps), ['delete'], 'one step, and it is the deletion');
  assert.deepEqual(a.toasts, [], 'nothing said about an emptied text');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Taken away'], 'and undo brings it back with its words');
});

/* ---------------------------------------------------------------- the empty-on-blur rule */

test('a text box given up empty leaves no trace: no object, no undo step, nothing saved', () => {
  const a = app();
  const { MB } = a;
  const steps = a.labels().length;
  const text = a.placeText();
  text.pm.blur();
  assert.equal(Object.keys(MB.featureLayers).length, 0, 'the box is gone');
  assert.equal(MB.features.draft(), null);
  assert.equal(a.labels().length, steps, 'no undo step');
  assert.deepEqual(a.saves, [], 'nothing saved');
  assert.deepEqual(a.toasts, [], 'and nothing said: the user wrote nothing');
});

test('a text placed, written in and then emptied is removed: never left behind, off the map and unseen', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText(); // (Geoman focused the box before it told the app the text exists)
  text.pm.type('a');
  MB.commitDebounced.flush(); // the commit a moment after the typing: the text is part of the project now
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['a']);

  text.pm.type(''); // Backspace
  text.pm.blur();   // and clicked away: the Select tool, the map or Escape - each takes the keyboard out of the box
  MB.flushEdits();
  assert.equal(Object.keys(MB.featureLayers).length, 0, 'the emptied text is gone, not kept as an object off the map');
  assert.deepEqual(a.textsOf(MB.serializeProject()), [], 'and nothing of it is saved');
  assert.match(a.toasts.join(' '), /Undo brings it back/, 'the user is told, with the way back');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['a'], 'one undo brings it back');
});

test('emptying a text saves no blank step in between: one undo brings its words back', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Wrong', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  const steps = a.labels().length;
  text.pm.enable(); // the text selected for editing
  text.pm.focus();
  ['Wron', 'Wro', 'Wr', 'W', ''].forEach(v => text.pm.type(v)); // Backspace held down
  assert.equal(MB.commitDebounced.flush(), false, 'no commit waits for an empty box: blur decides what it means');
  assert.equal(a.labels().length, steps, 'and no step was taken for it');

  text.pm.blur(); // more than a moment later
  assert.deepEqual(a.labels().slice(-2), ['add text', 'delete'], 'its words, then the deletion: no blank step between');
  assert.ok(!a.history().some(json => json.includes('"text":""')), 'no step ever held the text blank');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Wrong'], 'one undo brings the words back');
});

test('a save between a new text\'s first character and its commit does not put it in the project on its own', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('x');
  // a save falling in this moment (one that was due, or a pan): it serializes the project as it stands
  assert.deepEqual(a.textsOf(MB.serializeProject()), [], 'the box being written in is no part of what is saved yet');
  assert.equal(MB.features.isDraft(text), true, 'and it is still a draft: only a commit takes it in');
  MB.commitDebounced.flush();
  assert.equal(MB.features.isDraft(text), false, 'the commit takes it in, as one step');
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['x']);
});

test('a box written in and given up again leaves nothing behind, whatever a save did in between', () => {
  const a = app();
  const { MB } = a;
  MB.restoreFeature({ type: 'text', latlng: [5, 6], text: 'First', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  const steps = a.labels().length;
  const text = a.placeText();
  text.pm.type('x');
  MB.serializeProject(); // the save that lands between the character and its commit
  text.pm.type('');      // Backspace
  text.pm.blur();        // and away (Escape, a tool, the map)
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['First'], 'only the text that was really there');
  assert.equal(Object.keys(MB.featureLayers).length, 1);
  assert.equal(a.labels().length, steps, 'nothing of the box reached history');
  assert.deepEqual(a.toasts, [], 'and nothing was said: the user never gave it words to lose');
});

test('going on to another text box saves the words of the one before it, and drops it when it is empty', () => {
  const a = app();
  const { MB } = a;
  const first = a.placeText();
  first.pm.type('one'); // written in, not committed yet
  const second = a.placeText();
  assert.equal(MB.features.isDraft(first), false, 'the first one\'s words are in the project now');
  assert.equal(MB.features.isDraft(second), true);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['one']);
  const third = a.placeText(); // the second was left empty
  assert.equal(MB.featureLayers[second.mb.id], undefined, 'the empty one left no trace');
  assert.equal(MB.features.isDraft(third), true);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['one']);
});

test('the box before it being saved never takes the new empty box into the project', () => {
  const a = app();
  const { MB } = a;
  const first = a.placeText();
  first.pm.type('one');
  const second = a.placeText(); // straight on to another box, without leaving the first one first
  assert.equal(MB.features.isDraft(second), true, 'the new box is the draft from the moment it is made');
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['one'], 'and nothing empty went into the project');
  const step = a.history()[a.history().length - 1];
  assert.ok(step.includes('"text":"one"'), 'the step holds the words of the box before it');
  assert.ok(!step.includes('"text":""'), 'and not the new empty box');

  // and a previous box left empty the same way is removed, not saved
  const steps = a.labels().length;
  const third = a.placeText();
  assert.equal(MB.featureLayers[second.mb.id], undefined, 'the empty box left no trace');
  assert.equal(a.labels().length, steps, 'and no step was taken for it');
  assert.equal(MB.features.isDraft(third), true);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['one']);
});

test('a text box being written in is forgotten when its object is removed', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  MB.removeFeature(text.mb.id, { silent: true }); // (taken away by any other means than giving the box up)
  assert.equal(MB.features.draft(), null);
});

test('a draft text does not survive the project being replaced', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  assert.equal(MB.features.isDraft(text), true);
  MB.loadProject(MB.serializeProject());
  assert.equal(MB.features.draft(), null, 'nothing of the project that was replaced is still being written in');
});

test('a text that was already empty is left alone when the user clicks away from it', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: '', style: MB.deepClone(MB.currentStyle) }); // an older project's empty text
  MB.resetHistory();
  const steps = a.labels().length;
  text.pm.enable();
  text.pm.focus();
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], text, 'still there');
  assert.equal(a.labels().length, steps, 'no undo step');
  assert.deepEqual(a.toasts, []);

  // written in and cleared again in the same breath: it is as empty as the user found it, so it stays
  text.pm.enable();
  text.pm.focus();
  text.pm.type('x');
  text.pm.type('');
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], text, 'still there');
  assert.deepEqual(a.toasts, []);
});

test('a text the user empties is removed, undoably, and said so', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Wrong', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  text.pm.enable(); // the text selected for editing
  text.pm.focus();
  text.pm.type('');
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], undefined, 'gone from the project');
  assert.deepEqual(a.labels().slice(-1), ['delete'], 'one undo step for the deletion');
  assert.match(a.toasts.join(' '), /Undo brings it back/, 'the toast says it can be undone');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Wrong'], 'undo brings it back with its words');
});

test('a text being written in is left before anything takes it off the map: its words stay, an empty box goes whole', () => {
  // The browser blurs a box as it goes from the page, in the middle of its removal: an empty one would be removed a
  // second time there, which the page answers with an error (tests/e2e/text.spec.js), and the words of any other
  // would be saved in the step of what took them away. So by the time anything leaves the map, the box has been left.
  const routes = {
    'its layer hidden': MB => { MB.setLayerVisible(MB.activeLayer().id, false); MB.commit('layer visibility'); },
    'its layer deleted': MB => { MB.removeLayer(MB.activeLayer().id); MB.commit('delete layer'); },
    'hidden by itself': (MB, id) => MB.setFeatureVisible(id, false),
    'moved to a hidden layer': (MB, id) => MB.moveFeatureToLayer(id, MB.createLayer('Other', { visible: false, activate: false }).id)
  };
  for (const [route, go] of Object.entries(routes)) {
    for (const words of ['Typed', '']) {
      const a = app();
      const { MB } = a;
      const text = a.placeText();
      if (words) text.pm.type(words); // (and nothing saved of it yet)
      const remove = MB.map.removeLayer, held = [];
      MB.map.removeLayer = function (l) { held.push(text.pm.hasFocus()); return remove.call(this, l); };
      go(MB, text.mb.id);
      const what = route + (words ? ', written in' : ', still empty');
      assert.ok(held.length && !held.includes(true), what + ': the keyboard has left the box first');
      assert.equal(MB.features.draft(), null, what + ': no draft is left behind');
      if (!words) { assert.equal(Object.keys(MB.featureLayers).length, 0, what + ': it goes without a trace'); continue; }
      assert.equal(a.labels()[1], 'text', what + ': the words are a step of their own');
      MB.undo();
      assert.deepEqual(a.textsOf(MB.serializeProject()), ['Typed'], what + ': undoing the rest brings the text back');
    }
  }
});

test('leaving the box being written in looks at that box alone, however many objects are hidden or moved', () => {
  const a = app();
  const { MB } = a;
  const other = MB.createLayer('Other', { activate: false }), N = 200, ids = [];
  for (let i = 0; i < N; i++) {
    const l = MB.restoreFeature({ type: 'text', name: 'T' + i, latlng: [1, 2], text: 'Words', zoom: { on: true, op: '>', level: 20 } });
    ids.push(l.mb.id);
  }
  const written = MB.restoreFeature({ type: 'text', name: 'W', latlng: [1, 2], text: 'Written in' });
  // every object looked at, from here on
  let visits = 0;
  MB.featureLayers = new Proxy(MB.featureLayers, { get(t, k) { visits++; return t[k]; } });
  const visitsOf = fn => { visits = 0; fn(); return visits; };
  for (const writing of [false, true]) {
    if (writing) { MB.selectFeature(written); written.pm.focus(); }
    const where = writing ? 'with a box being written in' : 'with the keyboard elsewhere';
    assert.ok(visitsOf(() => ids.forEach(id => MB.features.leaveText(f => f.mb.id === id))) <= 2 * N, where + ': asked for each object');
    const objects = ids.map(id => MB.featureLayers[id]);
    assert.ok(visitsOf(() => objects.forEach(MB.applyZoomDisplay)) <= 10 * N, where + ': the zoom rules after a zoom');
  }
  assert.equal(written.pm.textArea.readOnly, false, 'none of them was the one being written in: its box is still open');
  MB.moveFeatureToLayer(written.mb.id, other.id);
  assert.equal(written.mb.layerId, other.id);
  assert.equal(written.mb.text, 'Written in');
});

test('an undo with a text emptied and not left yet takes the emptying back, not the text', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('Hello');
  MB.commitDebounced.flush();
  text.pm.type('');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Hello']);
});

test('typing in a text saves what it says; a box off the map never writes what it holds into the model', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Start', style: MB.deepClone(MB.currentStyle) });
  text.pm.enable();
  text.pm.focus();
  text.pm.type('Start and more');
  assert.equal(text.mb.text, 'Start and more');
  text.pm.blur();
  assert.equal(MB.serializeFeature(text).text, 'Start and more');

  // Off the map the box is out of date: what the Text field in Properties sets does not reach it (there is nothing
  // on the map to set), so anything the box says about itself from there must not write its stale words back over
  // the model.
  MB.setLayerVisible(MB.activeLayer().id, false);
  MB.features.setText(text, 'Set in Properties');
  text.pm.textArea.dispatch('input');
  assert.equal(text.mb.text, 'Set in Properties');
  assert.equal(MB.serializeFeature(text).text, 'Set in Properties');

  // and a text restored while its layer is hidden has a box that was never filled at all
  const kept = MB.restoreFeature({ type: 'text', latlng: [3, 4], text: 'Kept', style: MB.deepClone(MB.currentStyle) });
  assert.equal(kept.pm.getText(), '', 'nothing has filled it: it has never been on the map');
  kept.pm.textArea.dispatch('input');
  assert.equal(kept.mb.text, 'Kept');
  assert.equal(MB.serializeFeature(kept).text, 'Kept');
});

test('a save while an emptied box still has the keyboard does not write the text blank', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'hello', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  text.pm.enable();
  text.pm.focus();
  text.pm.type(''); // cleared, with the keyboard still in the box
  assert.equal(MB.features.textOf(text), 'hello', 'a box being written in that holds nothing is not blank yet');
  assert.equal(text.mb.text, 'hello', 'the model keeps the words until the user leaves the box');
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['hello'], 'so a save landing now keeps them');
  assert.equal(MB.flushEdits(), false, 'and nothing is waiting to save it blank');
  // leaving the box is what decides: emptied on purpose, so the text goes
  text.pm.blur();
  assert.equal(Object.keys(MB.featureLayers).length, 0);
  assert.match(a.toasts.join(' '), /Undo brings it back/);
});

test('an empty text written in and cleared again is saved as the empty text it is', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: '', style: MB.deepClone(MB.currentStyle) });
  MB.resetHistory();
  text.pm.enable();
  text.pm.focus();
  text.pm.type('abc');
  MB.commitDebounced.flush();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['abc']);
  text.pm.type('');
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], text, 'it was empty when the user went into it, so it stays');
  assert.equal(text.mb.text, '', 'and it is the empty text it is now');
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['']);
  assert.ok(!a.history()[a.history().length - 1].includes('"text":"abc"'), 'the clearing is saved, not left behind uncommitted');
});

test('clicking inside a text just written in still leaves the blur rule to the app', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('abc');
  MB.commitDebounced.flush();
  // A click inside the box selects the text and puts it back into edit mode: Geoman announces a blur although the
  // box never lost the keyboard, and no blur of its own ever follows it.
  // (The click has to reach the text for that: a box that keeps its clicks is one js/mapkit/html.js asks nobody about.)
  const ta = text.pm.textArea;
  assert.equal(MB.selected, null, 'written in, and not picked');
  assert.equal(ta._mbDisableClick, false, 'so the click in the box is let through to the text');
  MB.tools.current = 'select'; // "Keep drawing tool active" off: the Text tool has handed over
  text.fire('click', { originalEvent: {} });
  assert.equal(MB.selected, text, 'which picks it, with the first click');
  assert.equal(ta._mbDisableClick, true, 'and from then on a click in the box is the caret\'s alone');
  assert.equal(text.pm.hasFocus(), true, 'the keyboard never left it');
  assert.equal(MB.featureLayers[text.mb.id], text, 'the text is still there, with its words');
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['abc']);
  text.pm.type('');
  text.pm.blur();
  assert.equal(Object.keys(MB.featureLayers).length, 0, 'emptied and left: gone, not kept blank in the project');
  assert.match(a.toasts.join(' '), /Undo brings it back/);
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['abc'], 'one undo brings it back');
});

test('the Text field in Properties sets the model, the layer options and the box together', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'One', style: MB.deepClone(MB.currentStyle) });
  MB.features.setText(text, 'Two');
  assert.equal(text.mb.text, 'Two');
  assert.equal(text.pm.getText(), 'Two');
  assert.equal(text.options.text, 'Two', 'what Geoman fills the box with when it reaches the map again');
  MB.setLayerVisible(MB.activeLayer().id, false);
  MB.features.setText(text, 'Three');
  assert.equal(MB.serializeFeature(text).text, 'Three', 'and off the map the model is set');
});

test('a text emptied in Properties while it is off the map stays empty when it is shown again', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'abc', style: MB.deepClone(MB.currentStyle) });
  MB.setFeatureVisible(text.mb.id, false); // its own eye turned off: the box leaves the map with "abc" in it
  MB.features.setText(text, ''); // the Text field in Properties cleared
  MB.setFeatureVisible(text.mb.id, true);
  assert.equal(text.pm.getText(), '', 'shown again, the box does not get the old words back');
  assert.equal(MB.serializeFeature(text).text, '', 'and nothing puts them back into what is saved');
});

test('a text box counts as being typed in only while the box is live and the window has the keyboard', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'abc', style: MB.deepClone(MB.currentStyle) });
  assert.equal(MB.features.textFocused(), false, 'nothing is being typed in');
  text.pm.enable(); // the text selected for editing (Geoman lets the box be typed in)
  text.pm.focus();
  assert.equal(MB.features.textFocused(), true);
  a.windowFocused(false);
  assert.equal(MB.features.textFocused(), false, 'the app in the background: the caret stays, the keyboard does not');
  a.windowFocused(true);
  text.pm.textArea.readOnly = true; // a box that is not being edited (Geoman makes it read-only again)
  assert.equal(MB.features.textFocused(), false);
  text.pm.textArea.readOnly = false;
  text.pm.blur();
  assert.equal(MB.features.textFocused(), false);
});

test('undo and redo with a text selected leave history as they found it, keyboard in the box or in a panel', () => {
  for (const where of ['box', 'panel']) {
    const a = app();
    const { MB } = a;
    const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Note', style: MB.deepClone(MB.currentStyle) });
    MB.commit('add text');
    MB.restoreFeature({ type: 'marker', latlng: [3, 4], style: MB.deepClone(MB.currentStyle) });
    MB.commit('add marker');
    MB.selectFeature(text); // its box can be typed in now
    text.pm.focus();
    if (where === 'panel') a.focusPanel(); // on to a control of Properties (Bold, a field)

    // The rebuild takes the box off the map and Geoman says the text has left edit mode: neither is the user
    // leaving a box, and a commit from either in the middle of this would push the state back as a step of its own.
    MB.undo();
    assert.deepEqual(a.labels(), ['initial', 'add text'], `${where}: the step was taken back, and none added`);
    assert.equal(MB.canRedo(), true, `${where}: and it can be redone`);
    assert.deepEqual(a.textsOf(MB.serializeProject()), ['Note']);
    MB.redo();
    assert.deepEqual(a.labels(), ['initial', 'add text', 'add marker'], `${where}: redone`);
    assert.equal(Object.keys(MB.featureLayers).length, 2);
  }
});

test('an existing text emptied and left raises nothing and leaves one step: the deletion', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'hello', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  const steps = a.labels().length;
  MB.selectFeature(text);
  text.pm.focus();
  text.pm.type('');
  text.pm.blur(); // (the box is taken off the map in the middle of this, which blurs it again)
  assert.equal(Object.keys(MB.featureLayers).length, 0);
  assert.equal(a.labels().length, steps + 1, 'one step, not a removal running into itself');
  assert.deepEqual(a.labels().slice(-1), ['delete']);
});

test('typing the words back after emptying a box is saved all the same', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('a');
  text.pm.type('');  // Backspace, before the commit of the first character came
  text.pm.type('a'); // and typed again: the same words, and still unsaved
  assert.equal(MB.commitDebounced.pending()[0], 'text', 'a commit is waiting for it');
  assert.equal(MB.flushEdits(), true);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['a'], 'so closing the page now keeps the words');

  // and an existing text typed back to what it already said
  const other = MB.restoreFeature({ type: 'text', latlng: [3, 4], text: 'hello', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  MB.selectFeature(other);
  other.pm.focus();
  other.pm.type('hell');
  other.pm.type('hello');
  assert.equal(MB.commitDebounced.pending()[0], 'text', 'a commit is waiting for that too');
});

test('a commit while a new box has been written in and emptied again takes nothing of it into the project', () => {
  const a = app();
  const { MB } = a;
  const text = a.placeText();
  text.pm.type('a');
  text.pm.type(''); // emptied again: the model keeps the words only until the box is left
  MB.commit('something else'); // a commit from elsewhere settles any draft that holds something
  assert.equal(MB.features.isDraft(text), true, 'the box holds nothing, so it is still a draft');
  assert.deepEqual(a.textsOf(MB.serializeProject()), [], 'and nothing of it is in the project');
  text.pm.blur();
  assert.equal(Object.keys(MB.featureLayers).length, 0, 'given up empty: no trace');
});

test('undo commits typing that is still waiting: it takes that typing back, not the step before it', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'One', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  text.pm.enable(); // selected, so its box is open for writing
  text.pm.focus();
  text.pm.type('One two'); // the commit a moment later has not come yet
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['One'], 'the typing is what the undo took back');
  MB.redo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['One two'], 'and redo puts it back');
});

/* ---------------------------------------------------------------- pending typing is committed before a save */

test('the debounced commit can be flushed: the waiting call happens now, and only once', () => {
  const a = app();
  const { MB } = a;
  const calls = [];
  const d = MB.debounce(v => calls.push(v), 400);
  assert.equal(d.flush(), false, 'nothing waiting');
  d('a'); d('b');
  assert.equal(d.pending()[0], 'b', 'the arguments of the call that is waiting');
  assert.equal(d.flush(), true);
  assert.deepEqual(calls, ['b'], 'the last call, made now');
  assert.equal(d.flush(), false, 'and not again');
  assert.deepEqual(calls, ['b']);
  // and a call that has been overtaken can be dropped instead
  d('c');
  assert.equal(d.cancel(), true);
  assert.equal(d.pending(), null);
  assert.equal(d.flush(), false);
  assert.deepEqual(calls, ['b'], 'the dropped call never happened');

  // MB.flushEdits commits the text that is waiting
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'One', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  const steps = a.labels().length;
  text.pm.type('One more');
  assert.equal(a.labels().length, steps, 'the commit is still waiting');
  assert.equal(MB.flushEdits(), true);
  assert.deepEqual(a.labels().slice(-1), ['text']);
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['One more']);
  assert.equal(MB.flushEdits(), false);
});

test('emptying a box drops the commit its typing armed, and only that one', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Wrong', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  text.pm.enable();
  text.pm.focus();
  text.pm.type('Wron');
  assert.equal(MB.commitDebounced.pending()[0], 'text', 'the typing armed a commit');
  text.pm.type('');
  assert.equal(MB.commitDebounced.pending(), null, 'the commit of the words just deleted is dropped');

  // a commit waiting for something else is left alone: the debounce is shared with styling, moving and labeling
  MB.applyStyle(text, { textColor: '#ff0000' });
  assert.equal(MB.commitDebounced.pending()[0], 'style');
  text.pm.type('');
  assert.equal(MB.commitDebounced.pending()[0], 'style', 'the style commit still stands');
});

test('redo commits typing that is still waiting first: it is never thrown away by what redo puts back', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'One', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  MB.applyStyle(text, { textSize: 20 });
  MB.commitDebounced.flush(); // a second step, so there is something to redo after an undo
  MB.undo();
  assert.equal(MB.canRedo(), true);
  const live = MB.featureLayers[Object.keys(MB.featureLayers)[0]];
  live.pm.enable();
  live.pm.focus();
  live.pm.type('One two'); // typed, its commit still waiting
  MB.redo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['One two'], 'the typing stands');
  assert.equal(MB.canRedo(), false, 'and what could be redone is gone, as after any other change');
});

test('every path that saves, closes or replaces the project commits pending typing first', () => {
  assert.match(read('js/storage.js'), /MB\.saveNow = \(\) => \{ MB\.flushEdits\(\);/, 'the page being hidden or closed');
  const store = read('js/projectstore.js');
  assert.match(store, /P\.flush = async function \(\) \{\n    MB\.flushEdits\(\);/, 'before another project replaces this one');
  assert.match(store, /addEventListener\('beforeunload', e => \{\n      MB\.flushEdits\(\);/);
  assert.match(read('js/browserfiles.js'), /visibilityState !== 'hidden'\) return;\n    if \(MB\.flushEdits\) MB\.flushEdits\(\);/, 'the file this browser keeps, as the tab is hidden');
  const desktop = read('js/desktopfiles.js');
  assert.match(desktop, /D\.onFlush\(async \(\) => \{ MB\.flushEdits\(\);/, 'the desktop window closing');
  assert.match(desktop, /addEventListener\('pagehide', \(\) => \{\n    MB\.flushEdits\(\);/, 'and the file written as the page goes');
  const cloud = read('js/cloudsync.js');
  assert.match(cloud, /if \(open\) \{ if \(!MB\.features\.textFocused\(\)\) MB\.features\.leaveText\(\); MB\.flushEdits\(\); \}[\s\S]*?const localChanged =/, 'before a cloud copy decides whether this device has changes');
  assert.match(cloud, /if \(mine && MB\.features\.textFocused\(\)\) continue;/, 'and no cloud copy replaces the project while a text is being typed in');
  // the copy is fetched before it replaces anything: typing is checked again, and the pending commit taken, before
  // the first thing of that copy is written (tests/cloudsync.test.js drives the round itself)
  const take = cloud.match(/async function takeRemote\([\s\S]*?\n  \}/)[0];
  assert.match(take, /opts\.notWhileTyping && MB\.features\.textFocused\(\)/);
  assert.ok(take.indexOf("code = 'typing'") < take.indexOf('putSaved'), 'the check comes before the copy is saved here');
  assert.ok(take.indexOf('MB.flushEdits()') < take.indexOf('putSaved'), 'and so does the pending commit');
  assert.match(cloud, /e\.code !== 'network' && e\.code !== 'typing'/, 'and a round skipped that way is not an error');
});

test('a draft text is only taken into the project by a commit, never by a save', () => {
  // (the saving paths read the project through serializeProject; only MB.commit settles a draft before it does)
  assert.match(read('js/store.js'), /MB\.commit = function \(label\) \{\n    MB\.features\.settleDraft\(\);/);
  const project = read('js/project.js');
  assert.match(project, /const draft = MB\.features\.draft\(\);/, 'a save leaves a draft out rather than settling it');
  assert.doesNotMatch(project, /settleDraft/);
});

/* ---------------------------------------------------------------- the Text tool does not re-arm itself */

/* (The plugin's text tool re-armed itself on the next mouse move, which could come long after the user had moved on,
 * and js/tools.js held it to three rules from outside: not under another tool, not while the tool waits for a hidden
 * layer, and not when it is armed already. Nothing re-arms itself now - a mode is armed by the tool being chosen and
 * by nothing else (js/edit/draw.js) - so the patch and its case are gone; the hidden layer is the one rule left of
 * the three, and "the Text tool places nothing while its layer is hidden" in tests/draw.test.js keeps it.) */

/* (Nothing but the app takes an empty text box off the map. That used to be said to the drawing plugin as an option
 * of its text tool; there is no plugin to tell now, and what holds it is the app's own rule for a box that is left -
 * "a text placed, written in and then emptied is removed", "a text box given up empty leaves no trace" and the other
 * draft cases above, which drive js/features.js itself.) */

/* ---------------------------------------------------------------- the vendored Geoman these fixes read */

test('Geoman still fills a text box on the first add only, and empties it into the layer options on resize', () => {
  const geoman = read('vendor/geoman/leaflet-geoman.min.js');
  assert.ok(geoman.includes('this._layer.once("add",this._createTextMarker,this)'), 'the box is filled when the layer first reaches the map');
  assert.ok(geoman.includes('this._layer.options.text&&this.setText(this._layer.options.text)'), 'from the layer\'s own options');
  assert.ok(geoman.includes('this._layer.options.text=this.getText(),this._fireTextChange(this.getText())'), 'and every resize writes the box back into them');
  assert.ok(geoman.includes('_showHintMarkerAfterMoving(e){this.enable()'), 'the text tool still re-arms itself on the next mouse move');
  assert.ok(geoman.includes('enabled(){return this._enabled}'), 'and still keeps whether it is armed in _enabled');
  assert.ok(geoman.includes('!this.getText()&&this.options.removeIfEmpty&&this.remove()'), 'an empty box is Geoman\'s to remove only with removeIfEmpty on');
  // the box of a text just drawn is focused before Geoman says the text exists: the app never hears that first focus
  const end = geoman.indexOf('_showHintMarkerAfterMoving(e){');
  const create = geoman.slice(geoman.lastIndexOf('_createMarker(e){', end), end);
  assert.ok(create.indexOf('_createTextMarker(') < create.indexOf('_fireCreate('), 'still focused before pm:create');
});
