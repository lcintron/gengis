/* GenGIS map kit - class extension and events.
 *
 * The kit is GenGIS's own replacement for the value types and object model the app gets from its map library today
 * (MB.kit). It holds no drawing and knows no map: it is the vocabulary the app's ~250 L.* call sites speak, so that
 * when the engine changes the call sites do not. Nothing in the app uses it yet.
 *
 * This file is the two things everything else here is built on:
 *   - Class.extend, the way the app declares a subclass of something the library gave it (a control, a tile layer,
 *     an image overlay): a prototype of methods, an `options` object merged with the parent's, `statics`, `includes`,
 *     an `initialize` constructor, and Parent.prototype.method.call(this, ...) for the parts it wants to keep;
 *   - Evented, the subset of the library's event object the app leans on: on/off/once/fire with space-separated type
 *     names, an object of handlers, and a context the handler is called with (so `off(type, fn, ctx)` can find it
 *     again), and the way an event reaches what the object belongs to (a group hears what is inside it).
 * and the few plain helpers the app asks for by the library's own name: extend, stamp, setOptions and the address
 * template (MB.kit.Util).
 *
 * All of it is adapted from Leaflet 1.9.4 (BSD 2-Clause: js/mapkit/LICENSE-leaflet).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit = MB.kit || {};

  // TEMPORARY: the app's ~250 L.* call sites go on saying what they said until the one rename commit. The alias is
  // this very object, so everything the other kit files add to it is there under both names.
  window.L = kit;

  // Copy every own name of each source onto the target, as the library's own extend does.
  function extend(dest) {
    for (let i = 1; i < arguments.length; i++) {
      const src = arguments[i];
      for (const k in src) dest[k] = src[k];
    }
    return dest;
  }

  // "a b  c" -> ['a', 'b', 'c'] (an empty string is no type at all).
  const splitWords = s => String(s).trim().split(/\s+/).filter(Boolean);

  const falseFn = () => false;

  // An object's own number, handed out the first time it is asked for: what a group keys its members by.
  let lastId = 0;
  function stamp(obj) {
    if (!('_mbKitId' in obj)) obj._mbKitId = ++lastId;
    return obj._mbKitId;
  }

  // The options a constructor was handed, over the ones its class declares (and the class's own are never written
  // into: a copy is made the first time an object is given one of its own).
  function setOptions(obj, options) {
    if (!Object.prototype.hasOwnProperty.call(obj, 'options')) obj.options = obj.options ? Object.create(obj.options) : {};
    for (const k in options) obj.options[k] = options[k];
    return obj.options;
  }

  // One address filled in from a set of values: "{z}/{x}/{y}.png" with { z, x, y }. A name the values do not have is
  // an error, not an empty string, and a value that is a function is asked for the whole set (what the app's tile
  // address templates are built on).
  const TEMPLATE_RE = /\{ *([\w_ -]+) *\}/g;
  function template(str, data) {
    return str.replace(TEMPLATE_RE, function (whole, key) {
      let value = data[key];
      if (value === undefined) throw new Error('No value provided for variable ' + whole);
      else if (typeof value === 'function') value = value(data);
      return value;
    });
  }

  function Class() {}

  Class.extend = function (props) {
    props = props || {};
    // Every object gets its own options the moment it exists, with its class's as the fallback, so that an
    // `initialize` of its own may write into them before it has called setOptions itself - and so that two objects
    // of a class that declares options never share one.
    const NewClass = function () {
      setOptions(this);
      if (this.initialize) this.initialize.apply(this, arguments);
      this.callInitHooks();
    };

    const parentProto = NewClass.__super__ = this.prototype;
    const proto = Object.create(parentProto);
    proto.constructor = NewClass;
    NewClass.prototype = proto;

    // the parent class's statics (its own, not Function's), then this class's
    for (const k in this) {
      if (Object.prototype.hasOwnProperty.call(this, k) && k !== 'prototype' && k !== '__super__') NewClass[k] = this[k];
    }
    if (props.statics) extend(NewClass, props.statics);
    if (props.includes) extend.apply(null, [proto].concat(props.includes));

    extend(proto, props);
    delete proto.statics;
    delete proto.includes;

    // the parent's options are the fallback of this class's, never a shared object
    if (proto.options) {
      proto.options = parentProto.options ? Object.create(parentProto.options) : {};
      extend(proto.options, props.options);
    }

    proto._initHooks = [];
    proto.callInitHooks = function () {
      if (this._initHooksCalled) return;
      if (parentProto.callInitHooks) parentProto.callInitHooks.call(this);
      this._initHooksCalled = true;
      for (const hook of proto._initHooks) hook.call(this);
    };

    return NewClass;
  };

  // More methods onto a class that already exists, and more defaults into its options.
  Class.include = function (props) {
    const parentOptions = this.prototype.options;
    extend(this.prototype, props);
    if (props.options) { this.prototype.options = parentOptions; extend(this.prototype.options, props.options); }
    return this;
  };
  Class.mergeOptions = function (options) { extend(this.prototype.options, options); return this; };
  // Something to run at the end of every constructor, declared after the class was.
  Class.addInitHook = function (fn) {
    const args = Array.prototype.slice.call(arguments, 1);
    const init = typeof fn === 'function' ? fn : function () { this[fn].apply(this, args); };
    this.prototype._initHooks = this.prototype._initHooks || [];
    this.prototype._initHooks.push(init);
    return this;
  };

  /* ---------------------------------------------------------------- events */

  const Events = {
    on(types, fn, context) {
      if (typeof types === 'object') { for (const type in types) this._on(type, types[type], fn); }
      else for (const type of splitWords(types)) this._on(type, fn, context);
      return this;
    },

    off(types, fn, context) {
      if (!arguments.length) delete this._events;
      else if (typeof types === 'object') { for (const type in types) this._off(type, types[type], fn); }
      else {
        const all = arguments.length === 1; // off('click'): every handler of that type
        for (const type of splitWords(types)) { if (all) this._off(type); else this._off(type, fn, context); }
      }
      return this;
    },

    _on(type, fn, context, once) {
      if (typeof fn !== 'function') return;
      if (context === this) context = undefined; // (the object itself is the default: never kept as a different one)
      if (this._listens(type, fn, context)) return; // already listening: nothing changes, not even whether it is once
      const listeners = this._events = this._events || {}, list = listeners[type] = listeners[type] || [];
      const l = { fn, ctx: context };
      if (once) l.once = true;
      list.push(l);
    },

    // Whether this handler, with this context, is already listening for this type.
    _listens(type, fn, context) {
      const list = this._events && this._events[type];
      if (!list) return false;
      for (const l of list) if (l.fn === fn && l.ctx === context) return true;
      return false;
    },

    _off(type, fn, context) {
      if (!this._events) return;
      const list = this._events[type];
      if (!list) return;
      // every handler of that type: each is made a no-op first, so one taken off while the type is firing is not
      // still called by the event already under way
      if (arguments.length === 1) { for (const l of list) l.fn = falseFn; delete this._events[type]; return; }
      if (context === this) context = undefined;
      for (let i = 0; i < list.length; i++) {
        const l = list[i];
        if (l.ctx !== context || l.fn !== fn) continue;
        l.fn = falseFn; // a handler taken off while its type is firing must not still be called
        list.splice(i, 1);
        return;
      }
    },

    // Call everything listening for this type, with one event object: the data handed over, plus which type it is
    // and what fired it. With propagate, whatever this object belongs to hears it too (a click on something inside
    // a group is a click on the group).
    fire(type, data, propagate) {
      if (!this.listens(type, propagate)) return this;
      const event = extend({}, data, { type, target: this, sourceTarget: (data && data.sourceTarget) || this });
      const list = (this._events && this._events[type]) || [];
      for (const l of list.slice()) { // (a snapshot: a handler added by this event is not called by it)
        const fn = l.fn;
        if (l.once) this._off(type, fn, l.ctx);
        fn.call(l.ctx || this, event);
      }
      if (propagate) this._propagateEvent(event);
      return this;
    },

    listens(type, propagate) {
      const list = this._events && this._events[type];
      if (list && list.length) return true;
      if (propagate) for (const id in this._eventParents) if (this._eventParents[id].listens(type, propagate)) return true;
      return false;
    },

    // What else hears what this object fires: a group adds itself to everything put into it.
    addEventParent(obj) { this._eventParents = this._eventParents || {}; this._eventParents[stamp(obj)] = obj; return this; },
    removeEventParent(obj) { if (this._eventParents) delete this._eventParents[stamp(obj)]; return this; },
    _propagateEvent(e) {
      for (const id in this._eventParents) {
        this._eventParents[id].fire(e.type, extend({ layer: e.target, propagatedFrom: e.target }, e), true);
      }
    },

    once(types, fn, context) {
      if (typeof types === 'object') { for (const type in types) this._on(type, types[type], fn, true); }
      else for (const type of splitWords(types)) this._on(type, fn, context, true);
      return this;
    }
  };

  const Evented = Class.extend(Events);

  kit.Class = Class;
  kit.Evented = Evented;
  kit.extend = extend;
  kit.setOptions = setOptions;
  kit.stamp = stamp;
  kit.template = template;
  // The helpers the app reaches for by the library's own name for them (js/mapsources.js: Util.template). Only
  // these: the rest of the library's Util is timers, the DOM and the animation frame, which belong to the facade.
  kit.Util = { extend, setOptions, stamp, template, splitWords, falseFn };
})(window.MB);
