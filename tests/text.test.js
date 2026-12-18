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
  // Geoman's L.PM.Edit.Text
  class TextEdit {
    constructor(layer) { this._layer = layer; this.textArea = null; this.focused = false; }
    _initTextMarker() {
      this.textArea = { value: '', readOnly: true, style: {}, tagName: 'TEXTAREA', classList: classList(['pm-textarea']), focus() {}, select() {} };
      this._layer.once('add', () => this._createTextMarker()); // only the first time it reaches the map
    }
    _createTextMarker() { if (this._layer.options.text) this.setText(this._layer.options.text); this._autoResize(); }
    getText() { return this.textArea.value; }
    setText(v) { if (v !== undefined) this.textArea.value = v; this._autoResize(); }
    _autoResize() { this._layer.options.text = this.getText(); this._layer.fire('pm:textchange', { text: this.getText() }); }
    enabled() { return false; }
    // typing in the box, and clicking away from it
    type(v) { this.textArea.value = v; this._autoResize(); }
    focus() { this.focused = true; this._layer.fire('pm:textfocus'); }
    blur() { this.focused = false; this._layer.fire('pm:textblur'); }
  }
  class Marker extends Evented {
    constructor(latlng, options) {
      super();
      this._latlng = latlng; this.options = Object.assign({}, options); this._icon = null; this._map = null;
      if (this.options.textMarker) { this.pm = new TextEdit(this); this.pm._initTextMarker(); }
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
    removeLayer(l) { if (!this._on.has(l)) return this; this._on.delete(l); if (l.onRemove) l.onRemove(this); l._map = null; l.fire('remove'); return this; }
    getZoom() { return 12; }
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
    DomEvent: { stop() {}, stopPropagation() {} },
    Marker, Util: { falseFn: () => false }
  };
  const activeEl = { el: null };
  const ctx = {
    window: {}, L, console: { warn() {}, log() {}, error() {} }, Math, Date,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    document: { get activeElement() { return activeEl.el; }, createElement: () => ({ style: {}, classList: classList(), appendChild() {} }) }
  };
  vm.createContext(ctx);
  for (const f of ['js/util.js', 'js/store.js', 'js/features.js', 'js/project.js']) vm.runInContext(read(f), ctx, { filename: f });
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
  MB.tools = { current: 'select', picks: t => t === 'select', set() {} };
  MB.ui = {};
  MB.scaler = { follow() {}, place() {}, attach() {}, detach() {} };
  MB.snap = { show() {}, hide() {} };
  MB.data = null;
  MB.groupOf = () => null;
  MB.dropFromSelection = () => {};
  MB.clearMulti = () => {};
  MB.selectGroup = () => {};
  MB.toggleMulti = () => {};
  MB.createLayer('Layer 1');
  MB.resetHistory();
  saves.length = 0; // (the first step of history schedules a save of its own)
  // a text placed with the Text tool: Geoman puts the box on the map, then js/tools.js adds the feature
  const placeText = (opts) => {
    opts = opts || {};
    const g = MB.groups[opts.layerId || MB.activeLayer().id];
    const layer = L.marker(L.latLng(1, 2), { textMarker: true, text: '' });
    g.addLayer(layer);
    MB.addFeature(layer, { type: 'text', layerId: g === MB.groups[MB.activeLayer().id] ? MB.activeLayer().id : opts.layerId, style: MB.deepClone(MB.currentStyle) });
    MB.features.startDraft(layer); // as js/tools.js does on pm:create
    layer.pm.focus();
    return layer;
  };
  return {
    MB, L, saves, toasts, placeText,
    focusBox: layer => { activeEl.el = layer ? layer.pm.textArea : null; if (layer) layer.pm.textArea.readOnly = false; },
    labels: () => Array.from(MB.history.undo, h => h.label),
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

test('a text that was already empty is left alone when the user clicks away from it', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: '', style: MB.deepClone(MB.currentStyle) }); // an older project's empty text
  MB.resetHistory();
  const steps = a.labels().length;
  text.pm.focus();
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], text, 'still there');
  assert.equal(a.labels().length, steps, 'no undo step');
  assert.deepEqual(a.toasts, []);
});

test('a text the user empties is removed, undoably, and said so', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Wrong', style: MB.deepClone(MB.currentStyle) });
  MB.commit('add text');
  text.pm.focus();
  text.pm.type('');
  text.pm.blur();
  assert.equal(MB.featureLayers[text.mb.id], undefined, 'gone from the project');
  assert.deepEqual(a.labels().slice(-1), ['delete'], 'one undo step for the deletion');
  assert.match(a.toasts.join(' '), /Undo \(Ctrl\+Z\)/, 'the toast says it can be undone');
  MB.undo();
  assert.deepEqual(a.textsOf(MB.serializeProject()), ['Wrong'], 'undo brings it back with its words');
});

test('typing in a text saves what it says; a box off the map never writes an empty text into the model', () => {
  const a = app();
  const { MB } = a;
  const text = MB.restoreFeature({ type: 'text', latlng: [1, 2], text: 'Start', style: MB.deepClone(MB.currentStyle) });
  text.pm.focus();
  text.pm.type('Start and more');
  assert.equal(text.mb.text, 'Start and more');
  text.pm.blur();
  assert.equal(MB.serializeFeature(text).text, 'Start and more');
  // the layer is hidden and Geoman resizes the (empty, detached) box: the model stands
  MB.setLayerVisible(MB.activeLayer().id, false);
  text.pm._autoResize();
  assert.equal(text.mb.text, 'Start and more');
  assert.equal(MB.features.textOf(text), 'Start and more');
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

/* ---------------------------------------------------------------- pending typing is committed before a save */

test('the debounced commit can be flushed: the waiting call happens now, and only once', () => {
  const a = app();
  const { MB } = a;
  const calls = [];
  const d = MB.debounce(v => calls.push(v), 400);
  assert.equal(d.flush(), false, 'nothing waiting');
  d('a'); d('b');
  assert.equal(d.pending(), true);
  assert.equal(d.flush(), true);
  assert.deepEqual(calls, ['b'], 'the last call, made now');
  assert.equal(d.flush(), false, 'and not again');
  assert.deepEqual(calls, ['b']);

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

test('every path that saves, closes or replaces the project commits pending typing first', () => {
  assert.match(read('js/storage.js'), /MB\.saveNow = \(\) => \{ MB\.flushEdits\(\);/, 'the page being hidden or closed');
  const store = read('js/projectstore.js');
  assert.match(store, /P\.flush = async function \(\) \{\n    MB\.flushEdits\(\);/, 'before another project replaces this one');
  assert.match(store, /addEventListener\('beforeunload', e => \{\n      MB\.flushEdits\(\);/);
  const desktop = read('js/desktopfiles.js');
  assert.match(desktop, /D\.onFlush\(async \(\) => \{ MB\.flushEdits\(\);/, 'the desktop window closing');
  assert.match(desktop, /addEventListener\('pagehide', \(\) => \{\n    MB\.flushEdits\(\);/, 'and the file written as the page goes');
  const cloud = read('js/cloudsync.js');
  assert.match(cloud, /if \(open\) MB\.flushEdits\(\);[\s\S]*?const localChanged =/, 'before a cloud copy decides whether this device has changes');
  assert.match(cloud, /if \(mine && MB\.features\.textFocused\(\)\) continue;/, 'and no cloud copy replaces the project while a text is being typed in');
});

/* ---------------------------------------------------------------- the Text tool does not re-arm itself */

test('Geoman\'s text tool only re-arms itself while Text is the tool', () => {
  const tools = read('js/tools.js');
  const patch = tools.match(/const TextDraw = L\.PM[\s\S]*?\n      \}\n/)[0];
  const proto = { enable() { this.enabled = true; }, _createMarker() { this.made = true; }, _showHintMarkerAfterMoving() { this.rearmed = true; } };
  const L = { PM: { Draw: { Text: { prototype: proto } } } };
  const MB = { tools: { current: 'select', textWaits: false } };
  vm.runInNewContext(patch, { L, MB });

  // the mouse moves after another tool was chosen: Geoman's pending listener must do nothing
  proto._showHintMarkerAfterMoving({ latlng: { lat: 1, lng: 2 } });
  assert.equal(proto.rearmed, undefined, 'no re-arming under another tool');
  MB.tools.current = 'text';
  proto._showHintMarkerAfterMoving({ latlng: { lat: 1, lng: 2 } });
  assert.equal(proto.rearmed, true, 'with Text chosen it re-arms as Geoman means it to');
  // and never while the tool waits for a hidden layer to be shown
  proto.rearmed = undefined;
  MB.tools.textWaits = true;
  proto._showHintMarkerAfterMoving({ latlng: { lat: 1, lng: 2 } });
  assert.equal(proto.rearmed, undefined);
});

/* ---------------------------------------------------------------- the vendored Geoman these fixes read */

test('Geoman still fills a text box on the first add only, and empties it into the layer options on resize', () => {
  const geoman = read('vendor/geoman/leaflet-geoman.min.js');
  assert.ok(geoman.includes('this._layer.once("add",this._createTextMarker,this)'), 'the box is filled when the layer first reaches the map');
  assert.ok(geoman.includes('this._layer.options.text&&this.setText(this._layer.options.text)'), 'from the layer\'s own options');
  assert.ok(geoman.includes('this._layer.options.text=this.getText(),this._fireTextChange(this.getText())'), 'and every resize writes the box back into them');
  assert.ok(geoman.includes('_showHintMarkerAfterMoving(e){this.enable()'), 'the text tool still re-arms itself on the next mouse move');
});
