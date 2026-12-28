'use strict';
// A page, small enough to read: what the map kit's own files do to the document, and nothing more.
//
// The kit makes elements, gives them classes and attributes, puts them inside one another, listens for events on
// them and reads how large they are (js/mapkit/control.js, js/mapkit/map.js). That is the whole of what is here, so
// a test can say what the map built and what a press on one of its buttons did without a browser. Anything a kit
// file starts to need beyond this belongs in a browser case (tests/e2e), not in a larger fake.
const assert = require('node:assert/strict');

function makeElement(tag, doc) {
  const classes = new Set();
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children: [],
    // Plain properties, plus the two ways a custom property is read and written (--mb-bearing, on the map).
    style: {
      setProperty(k, v) { this[k] = String(v); },
      getPropertyValue(k) { return this[k] === undefined ? '' : this[k]; },
      removeProperty(k) { delete this[k]; }
    },
    attrs: {},
    textContent: '',
    _html: '',
    _listeners: {},
    clientWidth: 0,
    clientHeight: 0,
    // How large the browser would say it is: a test that needs a size sets these.
    offsetWidth: 0,
    offsetHeight: 0,
    scrollWidth: 0,
    scrollHeight: 0,
    nodeType: 1,

    get className() { return Array.from(classes).join(' '); },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : !!on; if (want) classes.add(c); else classes.delete(c); return want; }
    },

    get innerHTML() { return el._html; },
    set innerHTML(v) { el._html = String(v); },

    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k); },
    getAttributeNames() { return Object.keys(el.attrs); },
    removeAttribute(k) { delete el.attrs[k]; },

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      const i = before ? el.children.indexOf(before) : -1;
      if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    get firstChild() { return el.children[0] || null; },
    get lastChild() { return el.children[el.children.length - 1] || null; },

    addEventListener(type, fn) { (el._listeners[type] = el._listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = el._listeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    // A real event, as far as the kit reads one: it can be stopped and its default prevented, and the test can see
    // whether either happened.
    dispatch(type, extra) {
      const e = Object.assign({
        type, target: el, defaultPrevented: false, propagationStopped: false,
        preventDefault() { e.defaultPrevented = true; },
        stopPropagation() { e.propagationStopped = true; }
      }, extra || {});
      for (const fn of (el._listeners[type] || []).slice()) fn(e);
      return e;
    },
    listeners(type) { return (el._listeners[type] || []).slice(); },

    // What the test looks the built page over with: every element under this one, deepest last.
    all() {
      const out = [];
      const walk = n => n.children.forEach(c => { out.push(c); walk(c); });
      walk(el);
      return out;
    },
    find(predicate) { return el.all().find(predicate) || null; },
    querySelector(selector) {
      // Only what the kit itself asks for: a tag name, a .class, or an [attribute="value"].
      const m = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector);
      if (m) return el.find(n => n.getAttribute(m[1]) === m[2]);
      if (selector.startsWith('.')) return el.find(n => n.classList.contains(selector.slice(1)));
      return el.find(n => n.tagName === selector.toUpperCase());
    },
    getBoundingClientRect() { return { left: el._rect ? el._rect.left : 0, top: el._rect ? el._rect.top : 0, width: el.clientWidth, height: el.clientHeight }; }
  };
  return el;
}

// The document, with one element already in it per id the caller names.
function makeDocument(ids) {
  const byId = {};
  const doc = {
    baseURI: 'http://localhost/',
    createElement: tag => makeElement(tag, doc),
    getElementById: id => byId[id] || null,
    body: null,
    documentElement: null
  };
  doc.body = makeElement('body', doc);
  doc.documentElement = makeElement('html', doc);
  // The document listens too: a drag follows the pointer across the whole page, and Escape closes a bubble
  // wherever the keyboard is.
  const docEl = makeElement('div', doc);
  doc.addEventListener = (type, fn) => docEl.addEventListener(type, fn);
  doc.removeEventListener = (type, fn) => docEl.removeEventListener(type, fn);
  doc.dispatch = (type, extra) => docEl.dispatch(type, extra);
  doc.listeners = type => docEl.listeners(type);
  for (const id of ids || []) {
    const el = makeElement('div', doc);
    el.attrs.id = id;
    byId[id] = el;
    doc.body.appendChild(el);
  }
  doc.add = (id, el) => { byId[id] = el; return el; };
  return doc;
}

// The globals a kit file is loaded with: a page, a window, and the few browser facts the kit reads.
function makeWindow(doc, extra) {
  // The window listens too: a press ends wherever on the page the button comes up.
  const winEl = makeElement('div', doc);
  const win = Object.assign({
    addEventListener: winEl.addEventListener, removeEventListener: winEl.removeEventListener, dispatch: winEl.dispatch,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    CSS: { supports: () => true },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: el => (el && el.style) || {}
  }, extra || {});
  win.window = win;
  win.document = doc;
  win.navigator = win.navigator || { userAgent: 'node' };
  return win;
}

// The one check a page-building test repeats: an element with these classes exists under this one.
function withClass(root, ...classes) {
  const found = root.all().filter(n => classes.every(c => n.classList.contains(c)));
  assert.ok(found.length, 'an element with ' + classes.join(' + ') + ' was built');
  return found;
}

module.exports = { makeElement, makeDocument, makeWindow, withClass };
