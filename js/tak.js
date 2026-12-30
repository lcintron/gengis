/* GenGIS - live TAK: contacts, markers and shapes from a TAK server, and what this device sends to it
 * - the link itself is opened by native code (electron/tak.js, TakPlugin.java) over TLS with the user's certificate;
 *   a web page cannot open it, so the browser version keeps the file side only (js/cot.js)
 * - read first: nothing leaves this device until an object is sent, or "Send my position" is switched on
 * - one symbol per contact (frame by affiliation, in its team color, with a course arrow), a dot per TAK marker, and
 *   lines, polygons and circles in a pane of their own; click one for its details and to copy it into the project
 * - live items live here and nowhere else: they are in no layer, no undo step, no saved project and no cloud copy
 * Nothing is stored: the picture lives in memory only. The server's address, the callsign and the switches are
 * device settings (MB.settings.tak, no secret in them); the certificate is held by native code alone.
 *
 * API: MB.tak - init, enabledCount, panelHtml, bindPanel, propsNode, menuItems (the app's hooks); items, rt, conf,
 *   enable, disable, sendFeature, removeFeature, copyToProject, select, bridge.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;

  const MAX_ITEMS = 5000;   // live items kept at most; at the cap the one that goes out of date first goes
  const MAX_BYTES = 30 * 1024 * 1024; // and what they may come to in all: a count alone is no bound on memory
  const KEEP_REMARKS = 4096; // of an item's remarks (the popup shows the first 500): a copy into the project keeps them
  const KEEP_ATTRS = 40;     // fields of an item, each at most KEEP_ATTR characters
  const KEEP_ATTR = 1000;
  const MAX_SYMBOLS = 1500; // contacts and markers drawn at most
  const MAX_SHAPES = 500;   // lines, polygons and circles drawn at most
  const LABEL_ZOOM = 12;    // callsign labels from this zoom, whatever the count
  const LABEL_MAX = 150;    // ...or while no more contacts than this are drawn
  const GRACE = 30;         // s after its stale time: the item is taken off the map
  const BUDGET = 30;        // ms of reading per batch of events; the rest of the batch is dropped and counted
  const DRAW_MS = 250;      // events arrive many a second: drawn 4 times a second
  const MAV_MAX = 20;       // vehicles published at most
  const MAV_FRESH = 5000;   // ms: a vehicle heard from longer ago than this is not published
  const MAV_STALE = 15;     // s: how long a published vehicle's position stands
  const FIX_OLD = 60000;    // ms: a fix older than this is sent with its age in the remarks (a device standing still
                            // gets no new one, and its contact must not go stale on the server)
  const FIX_MAX = 900000;   // ms: and older than this it is no position at all any more
  const FAST_TRIES = 3;     // links in a row that may come straight back (native allows ~10 connections in 10 s)
  const SELF_TYPE = 'a-f-G-U-C';   // this device as a friendly ground unit, as ATAK sends itself
  const MAV_TYPE = 'a-f-A-M-F-Q';  // a published drone: friendly air, unmanned

  // ATAK's own team colors and roles, in its order: the server and every other client know these names.
  const TEAMS = ['White', 'Yellow', 'Orange', 'Magenta', 'Red', 'Maroon', 'Purple', 'Dark Blue', 'Blue', 'Cyan', 'Teal', 'Green', 'Dark Green', 'Brown'];
  const ROLES = ['Team Member', 'Team Lead', 'HQ', 'Sniper', 'Medic', 'Forward Observer', 'RTO', 'K9'];
  const AFF = {
    f: { name: 'Friend', color: '#6ec1ff' }, h: { name: 'Hostile', color: '#ff6b6b' },
    n: { name: 'Neutral', color: '#8fe38f' }, u: { name: 'Unknown', color: '#ffe066' }
  };
  // The affiliation frames, drawn in a 32 x 32 box: friend a rounded rectangle, hostile a diamond, neutral a square,
  // unknown a circle (the shapes MIL-STD-2525 uses, without its symbols).
  const FRAMES = {
    f: '<path d="M7 11a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3z"/>',
    h: '<path d="M16 4.5L27.5 16 16 27.5 4.5 16z"/>',
    n: '<path d="M5.5 5.5h21v21h-21z"/>',
    u: '<circle cx="16" cy="16" r="10.5"/>'
  };
  const ARROW = '<path d="M16 1l4.2 7.4h-8.4z"/>'; // the course arrow, at the top of the same box
  const MOVING = 0.5; // m/s: slower than this, no course arrow is drawn
  const coarse = () => !!(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const SIZE = coarse() ? 26 : 22, DOT = 12;

  // Sending an object: the one drawing in the app for it (there is no paper plane in MB.ICON).
  const SEND_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3L3 10.5l7.5 3 3 7.5z"/><path d="M10.5 13.5L21 3"/></svg>';

  /* ---------- what the link says, one fixed sentence per close code (never the bridge's own words) ---------- */
  const CODES = {
    NO_CERT: () => 'Import a connection package or a certificate first.',
    CLIENT_CERT_EXPIRED: () => 'Your certificate has expired. Ask your TAK administrator for a new one.',
    UNTRUSTED: () => 'The server\'s certificate is not from your CA. Not connected.',
    SERVER_CERT_EXPIRED: () => 'The server\'s certificate has expired. Not connected.',
    NAME_MISMATCH: () => 'The server\'s certificate is for another name. Check it once to connect.',
    PIN_CHANGED: () => 'The server\'s certificate has changed. Check it before connecting.',
    CLIENT_REJECTED: () => 'The server did not accept your certificate.',
    NOT_TLS: () => 'That port does not answer as a TAK TLS input. Check the port (8089).',
    REFUSED: at => `Connection refused at ${at}. Retrying.`,
    NOT_FOUND: () => 'Could not find that server. Check the address.',
    TIMEOUT: at => `No answer from ${at}. Retrying.`,
    UNREACHABLE: at => `No answer from ${at}. Retrying.`,
    RESET: () => 'Connection closed. Reconnecting.',
    CLOSED: () => 'Connection closed. Reconnecting.',
    BACKGROUND: () => 'Paused while the app was in the background.',
    FAILED: () => 'Connection failed. Retrying.'
  };
  // What a request the bridge refused outright says: the address is not one the link can use at all (the page keeps
  // to the same grammar, so this is the last net under it). Nothing will ask again, so no retry is promised.
  const STOPPED = at => `Cannot connect to ${at}. Check the address.`;
  // Nothing is gained by asking again after these: the user has something to do first.
  const NO_RETRY = ['NO_CERT', 'CLIENT_CERT_EXPIRED', 'UNTRUSTED', 'SERVER_CERT_EXPIRED', 'NAME_MISMATCH', 'PIN_CHANGED', 'CLIENT_REJECTED', 'NOT_TLS'];
  const CHECK_CODES = ['NAME_MISMATCH', 'PIN_CHANGED']; // the fingerprint can be confirmed for these
  // A call that answered with an error, in words. The bridge never passes a message on, only these codes, and any
  // call of it can answer 'failed' (Android), which is the last sentence here.
  const WHY = {
    no_cert: 'Import a connection package or a certificate first.',
    bad_password: 'That password did not open the file.',
    bad_file: 'That file could not be read.',
    expired: 'That certificate has expired.',
    gone: 'Choose the file again.', // the picked file is no longer held: it timed out, or the password was wrong too often
    busy: 'That file is still being read. Try again in a moment.', // a password is being tried already
    not_tls: 'That package does not connect over TLS. Ask your TAK administrator for an SSL package.',
    too_large: 'That file is too large.'
  };
  // (own keys only: a code of "constructor" or "__proto__" must find no function at all)
  const pick = (table, k, dflt) => (typeof k === 'string' && Object.hasOwn(table, k) ? table[k] : dflt);
  const why = e => pick(WHY, e, 'That did not work. Try it again.');
  const sentence = (code, at) => pick(CODES, code, CODES.FAILED)(at);
  const codeOf = c => (typeof c === 'string' && Object.hasOwn(CODES, c) ? c : 'FAILED');
  // The errors connect() itself can answer, as the close code they stand for.
  const CALL_CODE = { no_cert: 'NO_CERT', expired: 'CLIENT_CERT_EXPIRED', not_tls: 'NOT_TLS' };

  /* ---------- small helpers ---------- */
  const C = () => (MB.cot && MB.cot.read ? MB.cot : null); // the CoT mapping, once js/cot.js is there
  const LIM = () => (MB.cot && MB.cot.LIMITS) || { uid: 128, callsign: 96, remarks: 4096 };
  const text = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
  const int = (v, lo, hi, dflt) => { const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt; };
  const color6 = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : null);
  const now = () => Date.now();
  const affOf = it => (it && typeof it.aff === 'string' && Object.hasOwn(AFF, it.aff) ? it.aff : null);
  // A promise nobody waits for: a bridge that answers with a rejection must not reach the console as "unhandled".
  const quiet = p => { if (p && typeof p.catch === 'function') p.catch(() => {}); };
  // This machine and this network: reachable while the browser says the device is offline (a TAK server on the same
  // network, or on this very computer, answers either way).
  const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$|\.local$/i;
  // ...and a plain name with no dot in it ("takserver") is one this network resolves, never one out on the internet.
  const isLocal = host => { const h = String(host || ''); return !!h && (LOCAL.test(h) || !/[.:]/.test(h)); };

  /* ---------- what is kept of an event ----------
   * An event is read into an item of A's shape and then into the record below, which holds only what the map, the
   * popup and a copy into the project use, each field cut to a length. Every string is copied, because a piece cut
   * out of the event's text keeps the whole of that text in memory: 4,000 events of 256 KB would be a gigabyte of
   * strings nothing reads. The record carries its own rough size, so the store has a bound in bytes as well.
   */
  // A string of its own, no longer a window into the text it was cut from.
  const copy = (s, max) => {
    const t = (s == null ? '' : String(s)).slice(0, max);
    return t.length < 13 ? t : (' ' + t).slice(1); // (a short string is never a slice of another; a longer one is)
  };
  // A number within range, or null - and null for "not given", which `+null` would otherwise make a zero (an event
  // that says nothing about its altitude, course or speed must not read as 0 m, 0° and standing still).
  const fin = (v, lo, hi) => { if (v == null || v === '') return null; const n = +v; return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
  function countPoints(ll) {
    if (!Array.isArray(ll)) return 0;
    if (typeof ll[0] === 'number') return 1;
    let n = 0;
    for (const p of ll) n += countPoints(p);
    return n;
  }
  function keptItem(item, at) {
    const k = {
      uid: copy(item.uid, LIM().uid), type: copy(item.type, LIM().type),
      kind: item.kind, aff: affOf(item), name: copy(item.name, LIM().callsign),
      lat: +item.lat, lon: +item.lon, hae: fin(item.hae, -100000, 100000),
      course: fin(item.course, 0, 360), speed: fin(item.speed, 0, 1e6),
      team: copy(item.team, 32), role: copy(item.role, 32),
      color: color6(item.color), opacity: fin(item.opacity, 0, 1),
      fill: color6(item.fill), fillOpacity: fin(item.fillOpacity, 0, 1),
      weight: fin(item.weight, 1, 12),
      latlngs: item.latlngs || null, radius: fin(item.radius, 0.01, 2e7),
      remarks: copy(item.remarks, KEEP_REMARKS), attrs: {},
      time: fin(item.time, 0, 4e12) || at, start: fin(item.start, 0, 4e12), stale: fin(item.stale, 0, 4e12) || (at + 300000)
    };
    const src = item.attrs && typeof item.attrs === 'object' ? item.attrs : {};
    let n = 0, bytes = 240;
    for (const key of Object.keys(src)) {
      if (n++ >= KEEP_ATTRS) break;
      const kk = copy(key, 64), v = src[key];
      if (!kk) continue;
      const vv = typeof v === 'number' ? v : copy(v, KEEP_ATTR);
      Object.defineProperty(k.attrs, kk, { value: vv, writable: true, enumerable: true, configurable: true }); // (its own field, "__proto__" too)
      bytes += 2 * (kk.length + String(vv).length) + 48;
    }
    bytes += 2 * (k.uid.length + k.type.length + k.name.length + k.team.length + k.role.length + k.remarks.length);
    bytes += countPoints(k.latlngs) * 28;
    k.bytes = bytes;
    return k;
  }
  const ms = () => (typeof performance === 'object' && performance && performance.now ? performance.now() : Date.now());
  // 16 random hex digits for this device's own uid (never derived from anything about the device).
  function hex16() {
    const b = new Uint8Array(8);
    if (typeof crypto === 'object' && crypto && crypto.getRandomValues) crypto.getRandomValues(b);
    else for (let i = 0; i < 8; i++) b[i] = Math.floor(Math.random() * 256);
    return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const plural = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

  /* What an address may be, letter for letter the grammar the native links take (electron/tak.js: validate, and
   * TakPlugin.java). The page holds to the same rule so that a name they would refuse is seen here, where the
   * panel can ask for an address, instead of becoming a connection nobody can explain. */
  const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
  // An address in brackets is an IPv6 one or nothing: groups of up to four hex digits, "::" once, and the last
  // group may be written as IPv4 ("::ffff:192.168.0.1"). No zone id: what it means depends on the system.
  function isIPv6(s) {
    if (!s || s.length > 45 || /[^0-9a-f:.]/i.test(s)) return false;
    const halves = s.split('::');
    if (halves.length > 2) return false;
    let groups = 0;
    for (let i = 0; i < halves.length; i++) {
      const bits = halves[i] ? halves[i].split(':') : [];
      for (let k = 0; k < bits.length; k++) {
        const b = bits[k];
        if (i === halves.length - 1 && k === bits.length - 1 && b.includes('.')) { // the IPv4 tail: two groups
          const n = b.split('.');
          if (n.length !== 4 || !n.every(v => /^\d{1,3}$/.test(v) && +v <= 255 && (v === '0' || v[0] !== '0'))) return false;
          groups += 2;
          continue;
        }
        if (!/^[0-9a-f]{1,4}$/i.test(b)) return false;
        groups++;
      }
    }
    return halves.length === 2 ? groups <= 7 : groups === 8; // "::" stands for a group at least
  }
  // "192.168.1.20:8089", "takserver.example", "[::1]:8089" -> { host, port }; null when it is not an address.
  function parseAddr(input, dfltPort) {
    const s = String(input == null ? '' : input).trim().replace(/^ssl:\/*/i, '').replace(/\/+$/, '');
    if (!s) return null;
    const six = s.match(/^\[([0-9a-f:.]+)\](?::(\d+))?$/i);
    const m = six || s.match(/^([a-z0-9.-]+)(?::(\d+))?$/i);
    if (!m) return null;
    if (!(six ? isIPv6(m[1]) : HOSTNAME.test(m[1]))) return null;
    const port = m[2] ? +m[2] : (dfltPort || 8089);
    if (!(port >= 1 && port <= 65535)) return null;
    return { host: m[1], port };
  }
  const where = t => (t.host.includes(':') ? `[${t.host}]` : t.host) + ':' + t.port;
  // A certificate summary as a line: "user1 · until 2027-12-30" (the subject is the user's own, and is escaped where
  // it is shown).
  function certLine(s) {
    if (!s) return '';
    const d = new Date(+s.validTo);
    const until = isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : '';
    return [text(s.subject, 96) || 'Certificate', until ? 'until ' + until : ''].filter(Boolean).join(' · ');
  }

  /* ---------- module ---------- */
  MB.tak = {
    teams: TEAMS, roles: ROLES, parseAddr, affColor: a => pick(AFF, a, AFF.u).color,
    items: new Map(),   // uid -> { item, seen, marker, shape, box, ... }
    selected: null, popup: null, dirty: false, capped: 0,
    drawn: { symbols: 0, shapes: 0, contacts: 0 },
    cert: null,         // what native code holds: { client, ca, kept } - no call of it touches the secret store
    busy: false,        // a native call is running: its buttons are not pressed again meanwhile
    rt: {
      on: false, seq: 0, token: 0, link: 'off', code: null, peer: null, at: '', fails: 0, stopped: false,
      openAt: 0, heard: false, quick: 0, fast: 0, quiet: 0, // a link counts as having worked once it stood for a while or delivered something
      waitVisible: false, waitOnline: false, retry: null, draw: null, tick: null, selfT: null, mavT: null,
      mine: new Set(), sentAt: new Map(), bytes: 0, got: 0, ignored: 0, bad: 0, dropped: 0, sent: 0, refused: 0
    },

    // The per-device settings, every field checked as it is read: localStorage is edited by hand, and an old version
    // may have written something else.
    conf() {
      const s0 = MB.settings.tak;
      const s = MB.settings.tak = (s0 && typeof s0 === 'object' && !Array.isArray(s0)) ? s0 : {};
      s.host = text(s.host, 256);
      s.port = int(s.port, 1, 65535, 8089);
      s.on = !!s.on;
      s.labels = s.labels === undefined ? true : !!s.labels;
      s.shapes = s.shapes === undefined ? true : !!s.shapes;
      s.uid = /^GenGIS-[0-9a-f]{16}$/.test(s.uid) ? s.uid : '';
      s.callsign = text(s.callsign, LIM().callsign);
      s.team = TEAMS.includes(s.team) ? s.team : 'Cyan';
      s.role = ROLES.includes(s.role) ? s.role : 'Team Member';
      s.self = !!s.self;
      s.selfEvery = int(s.selfEvery, 2, 3600, 10);
      s.mav = !!s.mav;
      s.ping = !!s.ping;
      return s;
    },
    // Settings only, never MB.autosave: nothing about TAK belongs in a project.
    save() { MB.saveSettings(); },

    // The native link, in whichever shell has one.
    bridge() {
      const d = window.gengisDesktop && window.gengisDesktop.tak;
      if (d && d.available) return d;
      const n = MB.native && MB.native.tak;
      return n && n.available ? n : null;
    },

    init() {
      // Lines, polygons and circles over the user's objects, under the track logs; the symbols over live vessels and
      // under live aircraft and drones (js/ais.js, js/adsb.js, js/mavlink.js).
      MB.map.createPane('mb-tak-shape').style.zIndex = 610;
      MB.map.createPane('mb-tak').style.zIndex = 622;
      const b = this.bridge();
      if (b) {
        b.onEvents((token, events, dropped) => { if (token === this.rt.token && this.rt.on) this.intake(events, dropped); });
        b.onStatus((token, st) => { if (token === this.rt.token && this.rt.on) this.linkStatus(st); });
      }
      MB.map.on('zoomend', () => { this.applyPaneState(); if (this.rt.on) this.dirty = true; });
      MB.map.on('moveend', () => { if (this.rt.on) this.dirty = true; }); // items are only drawn in and near the view
      MB.on('units', () => this.updatePopup());
      // Android closes the link when the app leaves the foreground; it comes back when the app does.
      document.addEventListener('visibilitychange', () => {
        if (document.hidden || !this.rt.on || !this.rt.waitVisible) return;
        this.rt.waitVisible = false; this.connect();
      });
      window.addEventListener('online', () => {
        if (!this.rt.on || !this.rt.waitOnline) return;
        this.rt.waitOnline = false; this.connect();
      });
      this.applyPaneState();
      if (b) this.refreshCert();
      // The switch is this device's own choice and stands across restarts; with no link in this shell it stays off.
      if (this.conf().on && b) this.enable(true);
    },

    enabledCount() { return this.rt.on ? 1 : 0; },

    /* ----- off costs nothing: the timers run only while the link is on ----- */
    startTimers() {
      const rt = this.rt;
      if (!rt.draw) rt.draw = setInterval(() => { if (this.dirty) { this.dirty = false; this.render(); } }, DRAW_MS);
      // (the popup's own "seen" and "out of date in" move on every second, whether or not anything is drawn again)
      if (!rt.tick) rt.tick = setInterval(() => { this.expire(); this.updatePopup(); this.tickStatus(); }, 1000);
      this.applySend();
    },
    stopTimers() {
      const rt = this.rt;
      clearInterval(rt.draw); rt.draw = null;
      clearInterval(rt.tick); rt.tick = null;
      clearInterval(rt.selfT); rt.selfT = null;
      clearInterval(rt.mavT); rt.mavT = null;
    },
    // The two timers that send: started only while their switch is on and the link is on.
    applySend() {
      const cf = this.conf(), rt = this.rt, live = rt.on && rt.link === 'open';
      const want = (key, on, every, fn) => {
        if (on && live) { if (!rt[key]) rt[key] = setInterval(fn, every); }
        else if (rt[key]) { clearInterval(rt[key]); rt[key] = null; }
      };
      want('selfT', cf.self, cf.selfEvery * 1000, () => this.sendSelf());
      want('mavT', cf.mav, 1000, () => this.sendVehicles());
    },

    enable(quiet) {
      const cf = this.conf(), rt = this.rt;
      if (rt.on) return;
      if (!this.bridge()) { cf.on = false; return; } // no link in this shell: the files part is all there is
      rt.on = true; rt.fails = 0; rt.quick = 0; rt.fast = 0; rt.quiet = 0; rt.code = null; rt.stopped = false; rt.link = 'off';
      cf.on = true; this.save();
      this.startTimers();
      if (!parseAddr(cf.host, cf.port)) { // the status says so; the field takes the keyboard
        if (!quiet) { const el = document.querySelector('#takItem .tak-host'); if (el) el.focus(); }
        this.tickStatus();
        MB.emit('data');
        return;
      }
      this.connect();
      MB.emit('data');
    },

    disable() {
      const rt = this.rt;
      if (!rt.on) return;
      rt.on = false;
      this.hangUp();
      this.stopTimers();
      rt.link = 'off'; rt.code = null; rt.stopped = false; rt.peer = null; rt.waitVisible = rt.waitOnline = false;
      rt.got = rt.ignored = rt.bad = rt.dropped = 0;
      rt.mine.clear(); rt.sentAt.clear(); // what was sent is known for the session only, and this session is over
      this.conf().on = false; this.save();
      this.items.forEach(rec => this.drop(rec));
      this.items.clear();
      rt.bytes = 0;
      this.capped = 0; this.drawn = { symbols: 0, shapes: 0, contacts: 0 };
      if (this.popup) { const p = this.popup; this.popup = null; this.selected = null; MB.map.closePopup(p); }
      MB.emit('data');
    },

    toggle() { if (this.rt.on) this.disable(); else this.enable(); },

    // A new server address (reconnects while on).
    setHost(value, connect) {
      const cf = this.conf(), v = String(value || '').trim();
      const changed = cf.host !== v;
      if (changed) { cf.host = text(v, 256); this.save(); }
      if (this.rt.on && changed) { this.hangUp(); this.again(); }
      else if (!this.rt.on && connect) this.enable();
      this.tickStatus();
    },

    /* ----- the link ----- */
    hangUp() {
      const rt = this.rt, b = this.bridge();
      clearTimeout(rt.retry); rt.retry = null;
      if (rt.token && b) { try { quiet(b.disconnect(rt.token)); } catch (e) { /* closing already */ } }
      rt.token = 0;
      if (rt.link === 'open' || rt.link === 'connecting') rt.link = 'off';
      this.applySend();
    },

    connect() {
      const rt = this.rt, cf = this.conf(), b = this.bridge();
      this.hangUp();
      const t = parseAddr(cf.host, cf.port);
      rt.waitVisible = false; rt.waitOnline = false; // whatever it was waiting for, it is trying now
      // What the last attempt said is over, even where there is nothing to try: an address taken out of the box
      // must not leave the red of the one before it.
      rt.code = null; rt.stopped = false;
      if (!b || !t || !rt.on) return;
      if (this.offline(t.host)) { rt.waitOnline = true; this.tickStatus(); return; }
      const token = rt.token = ++rt.seq;
      rt.at = where(t); rt.link = 'connecting'; rt.peer = null; rt.openAt = 0; rt.heard = false;
      // Usually the call answers { ok: true } and the outcome comes as a status event; an { error } is the call
      // itself refusing, and a refused request would be refused again just the same.
      b.connect(token, t.host, t.port).then(res => {
        if (token !== rt.token || !res || !res.error) return;
        this.closed({ code: pick(CALL_CODE, res.error, 'FAILED') }, res.error === 'bad_request');
      }, () => { if (token === rt.token) this.closed({ code: 'FAILED' }); });
      this.tickStatus();
    },

    // A connection the user asked for - a new address, a new certificate, a fingerprint confirmed: the counts of
    // what went wrong before start again, because something has changed.
    again() {
      const rt = this.rt;
      rt.fails = 0; rt.quick = 0; rt.fast = 0; rt.quiet = 0;
      if (rt.on) this.connect();
    },

    // The device is offline and the server is not on this machine or this network: there is nothing to try.
    offline(host) {
      const off = typeof navigator === 'object' && navigator && navigator.onLine === false;
      return !!off && !isLocal(host);
    },

    // From native code: { state: 'open', peer, pinned } or { state: 'closed', code, peer }.
    linkStatus(st) {
      const rt = this.rt;
      if (st && st.state === 'open') {
        rt.link = 'open'; rt.code = null; rt.openAt = now(); rt.heard = false;
        rt.peer = st.peer || null; rt.pinned = !!st.pinned;
        const b = this.bridge();
        if (b && this.conf().ping) quiet(b.ping(rt.token, true)); // off on every new connection until it is set
        this.applySend();
        this.tickStatus();
        MB.emit('data');
        return;
      }
      this.closed(st || {});
    },

    // noRetry: the page asked for something the bridge refused outright, so the same ask would fail the same way.
    closed(st, noRetry) {
      const rt = this.rt, cf = this.conf();
      const code = codeOf(st && st.code), at = parseAddr(cf.host, cf.port);
      // A link that opened and closed in the same breath has not worked: a server that refuses this device at the
      // handshake would otherwise be asked again every second for as long as the app is open. Three of those in a
      // row say so in the status: with TLS 1.3 a refused client certificate often arrives as nothing but a close.
      const wasOpen = rt.link === 'open', up = wasOpen ? now() - rt.openAt : 0;
      const worked = wasOpen && (rt.heard || up >= 10000);
      // A link that really stood: the ten seconds are what tell a working connection from a server that hands
      // something over and hangs up again, which is no link to come straight back to and no quiet client either.
      const stood = wasOpen && up >= 10000;
      if (wasOpen) rt.quick = worked ? 0 : rt.quick + 1;
      // A link that stood ten seconds and really delivered something did its work: the waiting starts afresh (the
      // cycle is at least those ten seconds long, so this cannot reach native's limit of ~10 connections in 10 s).
      if (wasOpen && rt.heard && up >= 10000) rt.fails = 0;
      // A full minute up starts the fast tries again; a shorter one, however much it delivered, does not.
      if (wasOpen && up >= 60000) { rt.fast = 0; rt.fails = 0; }
      // Three working links the server itself closed inside a few minutes: it drops clients that say nothing, which
      // is what the keep-alive ping is for (a link that stood longer than that is a server doing nothing of the kind).
      if (wasOpen) {
        if (up >= 300000) rt.quiet = 0;
        else if (stood && (code === 'CLOSED' || code === 'RESET')) rt.quiet++;
      }
      rt.link = 'closed'; rt.code = code; rt.stopped = !!noRetry; rt.token = 0; rt.openAt = 0;
      if (st && st.peer) rt.peer = st.peer;
      this.applySend();
      this.tickStatus();
      MB.emit('data'); // the Check certificate button comes and goes with the code
      if (!rt.on || noRetry || NO_RETRY.includes(code)) return;
      // Android closes the link when the app leaves the foreground; the same code while the page is in front is a
      // drop like any other, and waiting for a return that already happened would wait for ever.
      if (code === 'BACKGROUND' && document.hidden) { rt.waitVisible = true; return; }
      if (this.offline(at ? at.host : '')) { rt.waitOnline = true; return; }
      this.retryLater(stood);
    },

    // Is this a link that nothing will ask about again? (A code the user has to do something about, or a request the
    // bridge refused outright.) The dot is off and the status says what it is, without promising a retry.
    halted() { const rt = this.rt; return !!(rt.code && (rt.stopped || NO_RETRY.includes(rt.code))); },

    // 1 s after a link that stood; otherwise 2, 4, 8, 16, 30 s.
    backoff(fails) { return Math.min(30000, 2000 * Math.pow(2, Math.min(Math.max(fails - 1, 0), 4))); },
    retryLater(stood) {
      const rt = this.rt;
      // A link that stood its ten seconds comes straight back - but only three times in a row: native allows about
      // ten connections in ten seconds, and a server that drops a working link every second must not spend them. One
      // that went in a breath, however much it delivered, waits longer each time, within a fifth either way, so that
      // a server coming up does not meet every device at the same moment.
      const fast = stood && rt.fast < FAST_TRIES;
      if (fast) rt.fast++; else { rt.fails++; rt.fast = 0; }
      const wait = fast ? 1000 : Math.round(this.backoff(rt.fails) * (0.8 + Math.random() * 0.4));
      clearTimeout(rt.retry);
      rt.retry = setTimeout(() => { if (rt.on) this.connect(); }, wait);
    },

    /* ----- events in ----- */
    // One batch of whole events as text. Reading stops after BUDGET ms; what is left is dropped and counted, so a
    // flood costs one frame and no more.
    intake(events, dropped) {
      const rt = this.rt, cot = C(), t0 = ms(), at = now();
      rt.dropped += Math.max(0, Math.round(+dropped) || 0);
      if (!cot || !Array.isArray(events)) return;
      for (let i = 0; i < events.length; i++) {
        if (i && ms() - t0 > BUDGET) { rt.dropped += events.length - i; break; }
        rt.got++;
        try {
          const ev = cot.parseOne(events[i]);
          const r = ev ? cot.read(ev, at) : null;
          if (!r) { rt.bad++; continue; }
          if (r.remove) { this.remove(r.remove); continue; }
          if (!r.item) { rt.ignored++; continue; }
          this.put(r.item, at);
        } catch (e) { rt.bad++; } // one bad event never stops the batch
      }
      this.dirty = true;
    },

    // What this device put on the server is not drawn back from it (its own contact, its published vehicles, the
    // objects it sent, and any object of the open project named the way this device names them).
    mine(uid) {
      const cf = this.conf(), rt = this.rt;
      if (rt.mine.has(uid)) return true;
      if (cf.uid && (uid === cf.uid || uid.indexOf(cf.uid + '.') === 0)) return true;
      const pid = MB.state && MB.state.projectId;
      if (pid) {
        const pre = 'GenGIS-' + pid + '-';
        if (uid.indexOf(pre) === 0 && MB.featureLayers && Object.hasOwn(MB.featureLayers, uid.slice(pre.length))) return true;
      }
      return false;
    },

    // Only what the page uses is kept, each field cut to a length and copied out of the event's own text.
    put(item, at) {
      if (!item || !item.uid || this.mine(item.uid)) return;
      const k = keptItem(item, at), rec = this.items.get(k.uid);
      this.rt.heard = true; // a real item, not the server's protocol offer: this link is doing its work
      if (rec) {
        const same = rec.item.kind === k.kind;
        this.rt.bytes += k.bytes - (rec.item.bytes || 0);
        rec.item = k; rec.seen = at; rec.box = null; rec.fresh = true;
        if (!same) this.drop(rec); // another kind of thing under the same uid: drawn anew
        if (this.rt.bytes > MAX_BYTES) this.evict(); // reports of the same uids fill the store as surely as new ones
        return;
      }
      if (this.items.size >= MAX_ITEMS || this.rt.bytes + k.bytes > MAX_BYTES) this.evict();
      this.items.set(k.uid, { item: k, seen: at, marker: null, shape: null, box: null, fresh: true });
      this.rt.bytes += k.bytes;
    },

    // At the cap - in items or in bytes - the items that go out of date first go (the selected one stays). A
    // twentieth of the store at once, not one per event: a flood of new uids would otherwise walk the whole store
    // for every single one of them.
    evict() {
      const list = [];
      this.items.forEach((rec, uid) => { if (uid !== this.selected) list.push([+rec.item.stale || 0, uid]); });
      list.sort((a, b) => a[0] - b[0]);
      const room = Math.ceil(MAX_ITEMS / 20);
      let i = 0;
      while (i < list.length && (this.items.size > MAX_ITEMS - room || this.rt.bytes > MAX_BYTES * 0.9)) this.remove(list[i++][1]);
    },

    remove(uid) {
      const rec = this.items.get(uid);
      if (!rec) return;
      this.drop(rec);
      this.items.delete(uid);
      this.rt.bytes = Math.max(0, this.rt.bytes - (rec.item.bytes || 0));
      if (uid === this.selected && this.popup) { const p = this.popup; this.popup = null; this.selected = null; MB.map.closePopup(p); }
      this.dirty = true;
    },

    // Taken off the map GRACE seconds after its stale time (a selected one stays while its popup is open). Nothing
    // is drawn again for a second in which nothing was removed and nothing faded: an idle picture costs no work.
    expire() {
      const at = now();
      let change = false;
      this.items.forEach((rec, uid) => {
        if (uid !== this.selected && at > (+rec.item.stale || 0) + GRACE * 1000) { this.remove(uid); change = true; return; }
        if ((rec.marker || rec.shape) && !!rec.dim !== this.stale(rec.item, at)) change = true;
      });
      if (change) this.dirty = true;
    },

    // Faded in the last quarter of its life, and once it is out of date.
    stale(item, at) {
      const start = item.start != null ? item.start : item.time;
      const life = (+item.stale || 0) - (+start || 0);
      return at >= (+item.stale || 0) || (life > 0 && at >= item.stale - life / 4);
    },

    /* ----- drawing ----- */
    isShape(item) { return item.kind === 'line' || item.kind === 'polygon' || item.kind === 'rectangle' || item.kind === 'circle'; },
    // Its own color; for a contact without one, its team's (the 14 TAK team colors), else its affiliation's.
    color(item) {
      if (color6(item.color)) return item.color;
      const team = item.kind === 'contact' && item.team && MB.cot && MB.cot.teamColor ? color6(MB.cot.teamColor(item.team)) : null;
      return team || pick(AFF, item.aff, AFF.u).color;
    },
    // On the map: the callsign, and nothing at all without one (css hides an empty label). In its details: the uid,
    // so that an unnamed item can still be told from another.
    label(item) { return item.name || item.uid; },

    // The box around a shape, so only the shapes in and near the view are drawn (kept until the item changes).
    box(rec) {
      if (rec.box) return rec.box;
      const it = rec.item;
      let s = it.lat, n = it.lat, w = it.lon, e = it.lon;
      const walk = p => {
        if (!Array.isArray(p)) return;
        if (typeof p[0] === 'number') { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); e = Math.max(e, p[1]); return; }
        p.forEach(walk);
      };
      walk(it.latlngs);
      if (it.radius > 0) {
        const d = it.radius / 111320, dx = d / Math.max(0.02, Math.cos(it.lat * Math.PI / 180));
        s -= d; n += d; w -= dx; e += dx;
      }
      rec.box = [s, w, n, e];
      return rec.box;
    },

    render() {
      if (!this.rt.on || !MB.map) return;
      const cf = this.conf(), at = now(), b = MB.map.viewBounds().pad(0.25);
      let symbols = 0, shapes = 0, contacts = 0;
      this.capped = 0;
      this.items.forEach((rec, uid) => {
        // One item that the map cannot take is dropped and counted; the ones after it are still drawn.
        try {
          const it = rec.item, sel = uid === this.selected, shape = this.isShape(it);
          let inView = sel;
          if (!inView) {
            if (shape) { const x = this.box(rec); inView = x[0] <= b.getNorth() && x[2] >= b.getSouth() && x[1] <= b.getEast() && x[3] >= b.getWest(); }
            else inView = b.contains([it.lat, it.lon]);
          }
          if (!inView || (it.kind !== 'contact' && !cf.shapes)) { this.drop(rec); return; }
          if (shape) {
            if (shapes >= MAX_SHAPES && !sel) { this.drop(rec); this.capped++; return; }
            shapes++;
            this.drawShape(rec, at, sel);
          } else {
            if (symbols >= MAX_SYMBOLS && !sel) { this.drop(rec); this.capped++; return; }
            symbols++;
            if (it.kind === 'contact') contacts++;
            this.drawSymbol(rec, at, sel);
          }
          rec.fresh = false;
        } catch (e) {
          this.rt.bad++;
          try { this.remove(uid); } catch (e2) { this.items.delete(uid); }
        }
      });
      this.drawn = { symbols, shapes, contacts };
      this.applyPaneState();
      this.updatePopup();
    },

    drawSymbol(rec, at, sel) {
      const it = rec.item, aff = AFF[it.aff] ? it.aff : 'u';
      const dot = it.kind !== 'contact';
      const color = this.color(it), label = it.name || '', dim = this.stale(it, at);
      const dir = !dot && it.course != null && it.speed != null && it.speed > MOVING ? Math.round(it.course) : null;
      const as = dot ? 'dot' : aff;
      const ll = [it.lat, it.lon];
      if (!rec.marker || rec.as !== as) {
        this.drop(rec);
        const size = dot ? DOT : SIZE;
        // The frame and the label stay upright to the screen; only the course arrow lies on the ground, so it keeps
        // its direction while the map is turned (css .mb-ground-angle).
        // (the inner element is the dot itself; the marker around it carries mb-tak-dot as its kind, and draws nothing)
        const html = dot ? '<i class="mb-tak-pip"></i>'
          // (the arrow starts hidden: a contact whose course nobody knows must not show one pointing north)
          : `<i class="mb-tak-dir mb-ground-angle" hidden><svg viewBox="0 0 32 32" aria-hidden="true">${ARROW}</svg></i>` +
            `<i class="mb-tak-sym"><svg viewBox="0 0 32 32" aria-hidden="true">${FRAMES[aff]}</svg></i><span class="mb-tak-label"></span>`;
        rec.marker = MB.kit.marker(ll, {
          pane: 'mb-tak', keyboard: false, bubblingMouseEvents: true,
          icon: MB.kit.divIcon({ className: 'mb-tak mb-tak-' + as, iconSize: [size, size], iconAnchor: [size / 2, size / 2], html })
        });
        rec.marker.on('click', ev => {
          const t = MB.tools.current;
          if (t !== 'select' && t !== 'move' && t !== 'present') return; // drawing tools keep the click
          MB.kit.DomEvent.stopPropagation(ev);
          this.select(it.uid);
        });
        rec.marker.addTo(MB.map);
        rec.as = as; rec.color = rec.label = rec.dir = rec.dim = rec.sel = null;
      } else if (rec.fresh) rec.marker.setLatLng(ll); // only a new report moves it
      const el = rec.marker.getElement();
      if (!el) return;
      if (rec.color !== color) { el.style.color = color; rec.color = color; }
      if (!dot) {
        if (rec.dir !== dir) { el.firstChild.style.transform = dir == null ? '' : `rotate(${dir}deg)`; el.firstChild.hidden = dir == null; rec.dir = dir; }
        if (rec.label !== label) { el.lastChild.textContent = label; rec.label = label; } // never HTML: an event's own text
      }
      if (rec.dim !== dim) { el.classList.toggle('stale', dim); rec.dim = dim; }
      if (rec.sel !== sel) { el.classList.toggle('sel', sel); rec.sel = sel; }
    },

    drawShape(rec, at, sel) {
      const it = rec.item, kind = it.kind;
      if (kind === 'circle' ? !(it.radius > 0) : !(it.latlngs && it.latlngs.length)) { this.drop(rec); return; } // nothing to draw
      const color = this.color(it), dim = this.stale(it, at);
      const style = {
        color, weight: int(it.weight, 1, 12, 3), opacity: (it.opacity == null ? 1 : it.opacity) * (dim ? 0.45 : 1),
        fill: kind !== 'line', fillColor: color6(it.fill) || color,
        fillOpacity: (kind === 'line' ? 0 : (it.fillOpacity == null ? 0.2 : it.fillOpacity)) * (dim ? 0.45 : 1)
      };
      if (!rec.shape || rec.as !== kind) {
        this.drop(rec);
        // hitStroke: it is filled to look at, but only its outline is a click, so the user's own objects under
        // another device's shape stay within reach (js/mapkit/draw.js).
        const opts = Object.assign({ pane: 'mb-tak-shape', interactive: true, bubblingMouseEvents: true, hitStroke: true }, style);
        if (kind === 'circle') rec.shape = MB.kit.circle([it.lat, it.lon], Object.assign({ radius: it.radius }, opts));
        else if (kind === 'line') rec.shape = MB.kit.polyline(it.latlngs, opts);
        else rec.shape = MB.kit.polygon(it.latlngs, opts);
        if (!rec.shape) return;
        rec.shape.on('click', ev => {
          const t = MB.tools.current;
          if (t !== 'select' && t !== 'move' && t !== 'present') return;
          MB.kit.DomEvent.stopPropagation(ev);
          this.select(it.uid);
        });
        rec.shape.addTo(MB.map);
        rec.as = kind; rec.styled = '';
      } else if (rec.fresh) { // a shape is given its geometry again only when a new report changed it
        if (kind === 'circle') { rec.shape.setLatLng([it.lat, it.lon]); if (rec.shape.setRadius) rec.shape.setRadius(it.radius); }
        else rec.shape.setLatLngs(it.latlngs);
      }
      const mark = JSON.stringify(style) + (sel ? '|sel' : '');
      if (rec.styled !== mark) {
        rec.shape.setStyle(sel ? Object.assign({}, style, { weight: style.weight + 2 }) : style);
        rec.styled = mark;
      }
      rec.dim = dim; // (what it is drawn as now: the second it fades is a second to draw it again, and no other)
    },

    drop(rec) {
      if (rec.marker) { MB.map.removeLayer(rec.marker); rec.marker = null; }
      if (rec.shape) { MB.map.removeLayer(rec.shape); rec.shape = null; }
      rec.as = null; rec.styled = '';
    },

    // Callsign labels: with Labels on, while few contacts are drawn or the map is zoomed in (the selected one always,
    // css .mb-tak.sel).
    applyPaneState() {
      const pane = MB.map && MB.map.getPane ? MB.map.getPane('mb-tak') : null;
      if (!pane) return;
      const show = !!this.conf().labels && (this.drawn.contacts <= LABEL_MAX || MB.chosenZoom() >= LABEL_ZOOM);
      pane.classList.toggle('labels', show);
    },

    /* ----- selection and popup ----- */
    select(uid) {
      const rec = this.items.get(uid);
      if (!rec) return;
      const prev = this.selected;
      this.selected = uid;
      if (prev && prev !== uid) { const p = this.items.get(prev); if (p) { p.sel = null; p.styled = ''; } }
      if (this.popup) { const old = this.popup; this.popup = null; MB.map.closePopup(old); }
      const node = document.createElement('div');
      node.className = 'mb-popup mb-tak-info';
      const presenting = !!(MB.presenter && MB.presenter.active); // nothing is added to the project while presenting
      node.innerHTML = '<div class="mb-popup-title"></div><table class="mb-datatable"></table>' +
        (presenting ? '' : `<div class="mb-popup-actions"><button type="button" class="btn small with-icon" data-tak-copy>${MB.ICON.copy}Copy into the project</button></div>`);
      node.addEventListener('click', e => { if (e.target.closest('[data-tak-copy]')) this.copyToProject(uid); });
      const popup = MB.kit.popup({ className: 'mb-data-popup', maxWidth: 330, offset: [0, -6], autoPanPadding: [20, 20] })
        .setLatLng([rec.item.lat, rec.item.lon]).setContent(node);
      popup.on('remove', () => {
        if (this.popup !== popup) return;
        this.popup = null; this.selected = null;
        const cur = this.items.get(uid);
        if (cur) { cur.sel = null; cur.styled = ''; }
        this.dirty = true;
      });
      this.popup = popup;
      this.render(); // draws the selection and fills the popup
      popup.openOn(MB.map);
      popup.options.autoPan = false; // brought into view as it opens, not again with every report
    },

    // Every value here comes from an event: each one escaped, and the remarks are text, never a link.
    updatePopup() {
      const popup = this.popup;
      if (!popup) return;
      const rec = this.items.get(this.selected), node = popup.getContent();
      if (!rec) return;
      const it = rec.item, at = now();
      const rows = [];
      const row = (k, v) => { if (v !== '' && v != null) rows.push(`<tr><td>${esc(k)}</td><td>${v}</td></tr>`); };
      const ago = s => (s < 2 ? 'now' : (s < 120 ? s + ' s ago' : Math.round(s / 60) + ' min ago'));
      const left = Math.round(((+it.stale || 0) - at) / 1000);
      row('Type', esc(it.type));
      row('Position', esc(MB.formatLatLng({ lat: it.lat, lng: it.lon })));
      row('Altitude', it.hae == null ? '' : `${Math.round(it.hae)} m HAE`);
      row('Course', it.course == null ? '' : `${Math.round(it.course)}°`);
      row('Speed', it.speed == null ? '' : esc(MB.mavlink ? MB.mavlink.speed(it.speed) : it.speed.toFixed(1) + ' m/s'));
      row('Remarks', it.remarks ? esc(it.remarks.slice(0, 500)) : '');
      row('Seen', ago(Math.max(0, Math.round((at - rec.seen) / 1000))));
      row('Out of date in', left > 0 ? (left < 120 ? left + ' s' : Math.round(left / 60) + ' min') : 'out of date');
      // Friend, hostile, neutral or unknown is a contact's own business: a marker or a shape has no side.
      const bits = [it.kind === 'contact' ? pick(AFF, it.aff, AFF.u).name : '', it.team, it.role].filter(Boolean);
      node.querySelector('.mb-popup-title').innerHTML =
        esc(this.label(it)) + (bits.length ? ` <span class="dim">· ${esc(bits.join(' · '))}</span>` : '');
      node.querySelector('.mb-datatable').innerHTML = rows.join('');
      popup.setLatLng([it.lat, it.lon]);
    },

    // Is an object of the project this TAK item already? (A second copy must not be a second object under the same
    // uid: the server would get two of them, and a removal would name both.)
    copiedAlready(uid) {
      const all = MB.featureLayers || {};
      return Object.keys(all).some(id => { const m = all[id] && all[id].mb; return !!(m && m.tak && m.tak.uid === uid); });
    },

    // An ordinary, editable object of the project, which remembers where it came from (tak: { uid, type }).
    copyToProject(uid) {
      const rec = this.items.get(uid), cot = C();
      if (!rec || !cot || !cot.toFeature || !MB.restoreFeature) return;
      if (MB.presenter && MB.presenter.active) return; // nothing is added to the project while it is being presented
      const base = MB.currentStyle ? MB.deepClone(MB.currentStyle) : undefined;
      const d = cot.toFeature(rec.item, base);
      if (!d) return;
      if (this.copiedAlready(uid)) delete d.tak; // the second copy is an object of its own, with no TAK event behind it
      let made = null;
      const run = () => {
        const lay = MB.activeLayer();
        made = MB.restoreFeature(Object.assign({}, d, { layerId: lay ? lay.id : undefined }));
        MB.emit('features');
        MB.commit('copy from TAK');
      };
      if (MB.batch) MB.batch(run); else run();
      // (a hidden active layer says so instead, as every other add does)
      if (!(MB.noteAdded && made && MB.noteAdded(made))) MB.toast('Copied into the project');
    },

    /* ----- sending ----- */
    // This device's own uid, made at the first send and kept from then on (never at load: an app that never sends
    // never makes one).
    deviceUid() {
      const cf = this.conf();
      if (!cf.uid) { cf.uid = 'GenGIS-' + hex16(); this.save(); }
      return cf.uid;
    },
    callsign() { return this.conf().callsign || 'GenGIS'; },
    // The position to send, or null. It counts while the location watch runs - a device standing still is given no
    // new fix for minutes at a time - and only up to FIX_MAX, after which it says nothing about where this is now.
    fixNow() {
      const loc = MB.locate;
      if (!loc || loc.watchId == null || !loc.fix || !loc.fix.latlng) return null;
      return now() - (+loc.fix.at || 0) <= FIX_MAX ? loc.fix : null;
    },
    // Is there a vehicle to publish right now?
    vehicleNow() {
      if (!MB.mavlink || !MB.mavlink.vehicles) return false;
      const at = now();
      let any = false;
      MB.mavlink.vehicles.forEach(v => { if (!any && !v.gcs && v.lat != null && at - v.seen <= MAV_FRESH) any = true; });
      return any;
    },
    live() { return !!(this.rt.on && this.rt.link === 'open' && this.rt.token && this.bridge()); },

    // One event out. Answers the reply's error, or '' when it was taken.
    async send(ev) {
      const rt = this.rt, b = this.bridge(), cot = C();
      if (!this.live() || !cot || !ev) return 'closed';
      let res = null;
      try { res = await b.send(rt.token, cot.wire(ev, now())); } catch (e) { res = { error: 'failed' }; }
      if (res && res.error) { rt.refused++; this.tickStatus(); return res.error; }
      rt.sent++;
      this.tickStatus();
      return '';
    },

    // What a refused send says. The server is never said to have taken anything in: "sent", never "delivered".
    notSent(err) {
      if (err === 'rate' || err === 'busy') return 'Not sent: too many at once';
      if (err === 'too_large') return 'Not sent: it is too large for TAK';
      if (err === 'bad_event') return 'Not sent: TAK did not take it';
      return 'Not sent: not connected';
    },

    // The event this object would go out as, or null when TAK has no shape for it (a picture, an SVG placement, or
    // geometry the mapping cannot express). Its uid is the one the mapping decided, and the only one this module
    // uses for sending, for removing and for the echo set: a copy of somebody's contact goes out under this
    // device's own uid, so sending it cannot overwrite them on the server (MB.cot.fromFeature).
    outEvent(layer) {
      const cot = C();
      if (!cot || !cot.fromFeature || !layer || !layer.mb || !MB.serializeFeature) return null;
      try { return cot.fromFeature(MB.serializeFeature(layer), { projectId: (MB.state && MB.state.projectId) || '', now: now() }); } catch (e) { return null; }
    },
    // What to say about an object TAK has no shape for.
    cannotSend(layer) { return layer.mb.type === 'svg' ? 'Pictures cannot be sent to TAK.' : 'This object cannot be sent to TAK.'; },

    async sendFeature(layer) {
      const rt = this.rt;
      if (!layer || !layer.mb) return false;
      if (!this.live()) { MB.toast('Not sent: not connected'); return false; }
      const ev = this.outEvent(layer);
      if (!ev) { MB.toast(this.cannotSend(layer)); return false; }
      // Its uid is this device's from this moment, not from the reply: the server may echo the event back before
      // the reply reaches the page, and that echo must not be drawn as somebody else's.
      const had = rt.mine.has(ev.uid);
      rt.mine.add(ev.uid);
      const err = await this.send(ev);
      if (err) { if (!had) rt.mine.delete(ev.uid); MB.toast(this.notSent(err)); return false; }
      rt.sentAt.set(ev.uid, now());
      this.remove(ev.uid); // it is this device's object now: the live item of that uid is not drawn twice
      MB.toast('Sent to TAK');
      this.markSent(layer);
      return true;
    },

    async removeFeature(layer) {
      const cot = C();
      if (!layer || !layer.mb || !cot || !cot.deleteEvent) return false;
      if (!this.live()) { MB.toast('Not sent: not connected'); return false; }
      const ev = this.outEvent(layer); // the same uid the send would use, and none for what cannot be sent at all
      if (!ev) { MB.toast(this.cannotSend(layer)); return false; }
      const err = await this.send(cot.deleteEvent(ev.uid, now()));
      if (err) { MB.toast(this.notSent(err)); return false; }
      this.rt.sentAt.delete(ev.uid);
      MB.toast('Removal sent to TAK'); // not "removed": every other device decides what it keeps
      return true;
    },

    // Own position, every selfEvery seconds while the switch is on. It never starts the location watch itself: with
    // no fix, nothing is sent and the status says what to turn on.
    sendSelf() {
      const cf = this.conf(), cot = C();
      if (!cf.self || !this.live() || !cot || !cot.position) return;
      const fix = this.fixNow();
      if (!fix) return; // the location is off, or its last fix is too old to say anything: nothing is sent
      const h = MB.locate.heading, age = Math.round((now() - (+fix.at || 0)) / 1000);
      this.send(cot.position({
        uid: this.deviceUid(), type: SELF_TYPE, callsign: this.callsign(),
        lat: fix.latlng.lat, lon: fix.latlng.lng, ce: fix.accuracy,
        course: h && h.deg != null ? h.deg : null, speed: null,
        team: cf.team, role: cf.role,
        // honest about its age: a device that stands still keeps its contact alive with the fix it has
        remarks: age > FIX_OLD / 1000 ? `Position ${age < 120 ? age + ' s' : Math.round(age / 60) + ' min'} old` : '',
        staleS: Math.max(15, cf.selfEvery * 3), how: 'm-g', now: now(),
        version: (MB.APP && MB.APP.version) || ''
      }));
    },

    // The MAVLink vehicles this device sees, once a second while the switch is on (at most MAV_MAX of them).
    sendVehicles() {
      const cf = this.conf(), cot = C();
      if (!cf.mav || !this.live() || !cot || !cot.position || !MB.mavlink) return;
      const at = now();
      let n = 0;
      MB.mavlink.vehicles.forEach(v => {
        if (n >= MAV_MAX || v.gcs || v.lat == null || at - v.seen > MAV_FRESH) return;
        n++;
        this.send(cot.position({
          // (the uid is made here, where something really is sent, and not a moment before)
          uid: this.deviceUid() + '.mav.' + v.sysid, type: MAV_TYPE, callsign: MB.mavlink.name(v),
          lat: v.lat, lon: v.lon, ce: null,
          course: MB.mavlink.heading(v), speed: v.gs,
          team: cf.team, role: cf.role,
          remarks: v.alt == null ? '' : `Alt ${Math.round(v.alt)} m MSL`, // hae is unknown: GenGIS has no geoid model
          staleS: MAV_STALE, how: 'm-g', now: at, version: (MB.APP && MB.APP.version) || ''
        }));
      });
    },

    /* ----- on an object: Properties and the context menu ----- */
    sentLine(uid) {
      const at = uid ? this.rt.sentAt.get(uid) : 0;
      return at && now() - at < 60000 ? 'Sent to TAK just now' : '';
    },

    // The row in Properties: shown only while a server is connected. Both buttons carry data-tak, so they stay
    // usable on a locked object (sending changes nothing about the object).
    propsNode(f) {
      if (!f || !f.mb || !this.live()) return null;
      const wrap = document.createElement('div');
      wrap.className = 'section tak-props';
      const ev = this.outEvent(f);
      if (!ev) { // nothing to press for an object TAK has no shape for: the row says why
        wrap.innerHTML = '<h3>TAK</h3><p class="note">' + esc(this.cannotSend(f)) + '</p>';
        return wrap;
      }
      const sent = this.sentLine(ev.uid);
      wrap.innerHTML = `<h3>TAK</h3>
        <div class="btn-row"><button type="button" class="btn small with-icon" data-tak="send">${SEND_ICON}Send to TAK</button><button type="button" class="btn small with-icon" data-tak="remove">${MB.ICON.trash}Remove from TAK</button></div>
        <div class="note tak-sent"${sent ? '' : ' hidden'}>${esc(sent)}</div>`;
      wrap.addEventListener('click', e => {
        const b = e.target.closest('[data-tak]');
        if (!b) return;
        if (b.dataset.tak === 'send') this.sendFeature(f); else this.removeFeature(f);
      });
      return wrap;
    },

    // After a send, the row says so without Properties being drawn again (an edit would be lost).
    markSent(layer) {
      const el = document.querySelector('#propsBody .tak-props .tak-sent');
      if (!el || MB.selected !== layer) return;
      el.textContent = 'Sent to TAK just now';
      el.hidden = false;
    },

    // The context menu's items (no icons there), while a server is connected and the object is one TAK can hold.
    menuItems(layer) {
      if (!layer || !layer.mb || !this.live() || !this.outEvent(layer)) return [];
      return [
        { sep: true },
        { label: 'Send to TAK', action: () => this.sendFeature(layer) },
        { label: 'Remove from TAK', action: () => this.removeFeature(layer) }
      ];
    },

    /* ----- the certificate, held by native code ----- */
    // One native call at a time, with its buttons disabled while it runs (a file dialog stands in front of the app,
    // and a second press would open a second one). A dialog's ✕ and Done stay pressable.
    setBusy(on) {
      document.querySelectorAll('#takItem .btn-row button, #takCertDialog [data-pick], #takCertDialog [data-unlock]')
        .forEach(b => { b.disabled = !!on; });
    },
    async call(fn) {
      if (this.busy) return null;
      this.busy = true;
      this.setBusy(true);
      try { return await fn(); } catch (e) { return { error: 'failed' }; } finally { this.busy = false; this.setBusy(false); }
    },
    async refreshCert() {
      const b = this.bridge();
      if (!b) return null;
      let st = null;
      try { st = await b.state(); } catch (e) { st = null; }
      this.cert = st && typeof st === 'object' ? st : null;
      MB.emit('data');
      return this.cert;
    },
    hasCert() { return !!(this.cert && this.cert.client); },

    async importPackage() {
      const b = this.bridge();
      if (!b || this.busy) return;
      const res = await this.call(() => b.importPackage());
      if (!res || res.canceled) return;
      if (res.error) { MB.toast(why(res.error), 5000); return; }
      this.cert = res.state && typeof res.state === 'object' ? res.state : this.cert;
      const t = parseAddr(res.host, res.port);
      if (t) {
        const cf = this.conf();
        cf.host = where(t); cf.port = t.port; this.save();
        const box = document.querySelector('#takItem .tak-host'); // (a box that was typed in no longer follows its value attribute)
        if (box) box.value = cf.host;
      }
      MB.toast('Connection package imported');
      MB.emit('data');
      this.again();
    },

    async forget() {
      const b = this.bridge();
      if (!b || this.busy) return;
      if (!(await MB.ask('Forget the certificate and this server\'s fingerprint?', 'Forget', 'Cancel', { danger: true, yesIcon: 'trash' }))) return;
      if (this.busy) return; // (something else was started while the question stood: nothing is half done here)
      this.hangUp();
      await this.call(() => b.forget());
      // Nothing of the old identity is kept: the next send makes a new device uid, and what was sent under the old
      // one is no longer this device's business.
      const cf = this.conf();
      cf.uid = ''; this.save();
      this.rt.mine.clear(); this.rt.sentAt.clear();
      await this.refreshCert();
      this.again(); // so the status says what is missing, instead of "Connecting" for ever
      this.tickStatus();
    },

    // The fingerprint is confirmed in a native dialog: a page cannot pin a certificate by itself.
    async checkCert() {
      const b = this.bridge(), cf = this.conf(), t = parseAddr(cf.host, cf.port);
      if (!b || !t || this.busy) return;
      const res = await this.call(() => b.confirmPin(t.host, t.port));
      if (!res || res.canceled) return;
      // The certificate to show is the one of the last refused handshake, which is held in memory only: after a
      // restart there is nothing to show, and the way to see it again is to connect once more.
      if (res.error && res.error !== 'nothing_to_confirm') { MB.toast(why(res.error), 5000); return; }
      this.again();
    },

    /* ----- the panel (drawn inside the Data tab by MB.data.renderPanel) ----- */
    // What this device is sending of its own accord, in words, for the status, the dot and the block's note: it is
    // never a thing to find out by reading the switches. What is switched on but not going out yet says so too, so
    // that the switch is plain either way.
    sending() {
      const cf = this.conf(), live = this.live();
      const bits = [];
      if (cf.self && live && this.fixNow()) bits.push('sending your position');
      if (cf.mav && live && this.vehicleNow()) bits.push('publishing drones');
      return bits.join(' and ');
    },
    // A switch that is on while there is no link: what it will do once there is one.
    pending() {
      const cf = this.conf();
      if (this.live()) return '';
      const bits = [];
      if (cf.self) bits.push('send your position');
      if (cf.mav) bits.push('publish drones');
      return bits.length ? 'will ' + bits.join(' and ') + ' when connected' : '';
    },
    // And while there is a link: what a switch that is on has nothing to send - a position the device has not given
    // (the location off, or on and still looking), or no drone on the air.
    missing() {
      const cf = this.conf(), bits = [];
      if (!this.live()) return bits;
      if (cf.self && !this.fixNow()) bits.push(MB.locate && MB.locate.watchId != null ? 'waiting for a current position' : 'Turn on My location to send your position');
      if (cf.mav && !this.vehicleNow()) bits.push('no drone heard yet');
      return bits;
    },

    // How the block's first note ends: what this device is sending, what it will send once connected, what it is
    // waiting for, or that nothing goes out by itself.
    noteEnd() {
      const sending = this.sending(), pending = this.pending();
      const miss = this.missing().map(t => t.charAt(0).toUpperCase() + t.slice(1) + '.').join(' ');
      if (sending) return 'This device is ' + sending + '.' + (miss ? ' ' + miss : '');
      if (pending) return 'This device ' + pending + '.';
      if (miss) return miss;
      return this.conf().ping ? 'Nothing is sent until you send it, apart from the keep-alive ping.' : 'Nothing is sent until you send it.';
    },

    statusText() {
      const rt = this.rt, cf = this.conf(), at = parseAddr(cf.host, cf.port);
      if (!rt.on) return 'Off';
      if (!at) return 'Enter the server\'s address.';
      if (this.offline(at.host)) return 'Offline';
      // What is appended only belongs to a link that is up or coming up: on a refusal there is nothing being sent
      // and nothing to say about the certificate's storage.
      const tail = [];
      const sending = this.sending(), pending = this.pending();
      if (sending) tail.push(sending);
      if (pending) tail.push(pending);
      tail.push(...this.missing());
      if (this.cert && this.cert.client && this.cert.kept === false) tail.push('This device cannot encrypt the certificate, so it is kept until the app closes');
      const end = t => t + (tail.length ? ' · ' + tail.join(' · ') : '');
      if (rt.link === 'closed' && rt.code) {
        if (rt.stopped) return STOPPED(rt.at || where(at)); // the bridge refused the request itself: nothing is waiting
        // With TLS 1.3 a server that will not have this client often says nothing at all and closes: three links
        // that opened and went in a breath say so, rather than "reconnecting" over and over.
        if (rt.quick >= 3 && (rt.code === 'CLOSED' || rt.code === 'RESET')) return 'The server closes the connection right away. It may not accept your certificate.';
        // ...and one that keeps dropping a client which says nothing is what the keep-alive ping is for.
        if (rt.quiet >= 3 && !cf.ping && (rt.code === 'CLOSED' || rt.code === 'RESET')) return 'Connection closed. Reconnecting. Try the keep-alive ping.';
        return sentence(rt.code, rt.at);
      }
      if (rt.link !== 'open') return end(`Connecting to ${rt.at || where(at)}…`);
      if (!rt.got) return end('Connected. Waiting for data…');
      let contacts = 0, other = 0;
      this.items.forEach(rec => { if (rec.item.kind === 'contact') contacts++; else other++; });
      const bits = [plural(contacts, 'contact'), `${other.toLocaleString()} markers and shapes`, 'live'];
      if (this.capped) bits.push(`${(this.drawn.symbols + this.drawn.shapes).toLocaleString()} drawn; zoom in for the rest`);
      const skipped = rt.ignored + rt.bad + rt.dropped;
      if (skipped) bits.push(`${skipped.toLocaleString()} skipped`);
      return end(bits.join(' · '));
    },

    // The section's dot (MB.data.dotHtml): green while the link is on, and its words say what is being sent, so a
    // folded block says it too.
    dot() {
      const rt = this.rt;
      if (!rt.on) return ['off', 'Off'];
      // A refusal nothing will ask about again is not a link: the dot says so in the same words as the status line.
      if (this.halted()) return ['off', this.statusText()];
      const words = [this.sending(), this.pending(), ...this.missing()].filter(Boolean);
      return ['on', 'On · ' + this.countText() + (words.length ? ' · ' + words.join(' · ') : '')];
    },
    countText() {
      if (!this.rt.on) return 'off';
      return (this.drawn.symbols + this.drawn.shapes) + ' shown';
    },

    tickStatus() {
      const rt = this.rt;
      const st = document.getElementById('takStatus');
      if (st) {
        MB.setZoomText(st, this.statusText());
        st.classList.toggle('err', !!(rt.on && this.halted()));
      }
      MB.data.setDot(document.getElementById('takCount'), ...this.dot());
      const sent = document.getElementById('takSent');
      if (sent) {
        const t = rt.sent || rt.refused ? `Sent ${rt.sent.toLocaleString()} · refused ${rt.refused.toLocaleString()}` : '';
        if (sent.textContent !== t) sent.textContent = t;
        sent.hidden = !t;
      }
      const cert = document.getElementById('takCert');
      if (cert) {
        const t = this.hasCert() ? 'Certificate: ' + certLine(this.cert.client) : 'No certificate yet';
        if (cert.textContent !== t) cert.textContent = t;
      }
    },

    matches(q, filter) {
      const on = this.rt.on;
      if (filter === 'on' && !on) return false;
      if (filter === 'off' && on) return false;
      if (!q) return true;
      return 'tak atak wintak itak cursor on target cot data package contacts markers shapes team server'.includes(q);
    },

    panelHtml(q, filter) {
      if (!this.matches(q, filter)) return '';
      const cf = this.conf(), rt = this.rt, b = !!this.bridge();
      const check = b && rt.on && CHECK_CODES.includes(rt.code);
      const busy = this.busy ? ' disabled' : ''; // while a native dialog is open in front of the app
      const sending = this.sending();
      const link = !b ? '' : `<div class="section"><div class="data-item${rt.on ? ' on' : ''}" id="takItem">
          <div class="ds-head"><label class="check"><input type="checkbox" data-act="tak-toggle"${rt.on ? ' checked' : ''}> <span class="dname">TAK server</span></label>${MB.data.infoIcon('Connects to the TLS input of your TAK server (port 8089) with the certificate your TAK administrator gave you. GenGIS reads the picture; nothing is sent until you send it.')}</div>
          <div class="row adsb-row"><label>Server</label><input type="text" class="tak-host" data-keep-focus value="${esc(cf.host)}" placeholder="192.168.1.20:8089" inputmode="url" autocapitalize="off" spellcheck="false"></div>
          <div class="note tak-cert" id="takCert">${esc(this.hasCert() ? 'Certificate: ' + certLine(this.cert.client) : 'No certificate yet')}</div>
          <div class="btn-row"><button type="button" class="btn small with-icon wrap" data-act="tak-import"${busy}>${MB.ICON.upload}Import connection package</button><button type="button" class="btn small with-icon" data-act="tak-cert"${busy}>${MB.ICON.key}Certificate</button><button type="button" class="btn small danger with-icon" data-act="tak-forget"${this.hasCert() ? '' : ' hidden'}${busy}>${MB.ICON.trash}Forget</button></div>
          <div class="dstatus${rt.on && this.halted() ? ' err' : ''}" id="takStatus">${MB.zoomText(this.statusText())}</div>
          <div class="btn-row"${check ? '' : ' hidden'}><button type="button" class="btn small primary with-icon wrap" data-act="tak-check"${busy}>${MB.ICON.key}Check certificate</button></div>
        </div></div>
        <div class="section"><h3>On the map</h3><div class="data-item adsb-display">
          <div class="subsets"><label class="sub"><input type="checkbox" id="takLabels"${cf.labels ? ' checked' : ''}>Labels</label><label class="sub"><input type="checkbox" id="takShapes"${cf.shapes ? ' checked' : ''}>Markers and shapes</label></div>
          <div class="note">Blue: friend. Red: hostile. Green: neutral. Yellow: unknown. Faded: out of date.</div>
        </div></div>
        <div class="section"><h3>Send</h3><div class="data-item adsb-display">
          <div class="subsets"><label class="sub"><input type="checkbox" id="takSelf"${cf.self ? ' checked' : ''}>Send my position</label></div>
          <div id="takSelfFields"${cf.self ? '' : ' hidden'}>
            <div class="row adsb-row"><label>Callsign</label><input type="text" id="takCallsign" data-keep-focus value="${esc(cf.callsign)}" placeholder="GenGIS" maxlength="${LIM().callsign}" autocapitalize="off" spellcheck="false"></div>
            <div class="row adsb-row"><label>Team</label><select id="takTeam">${TEAMS.map(t => `<option value="${esc(t)}"${cf.team === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
            <div class="row adsb-row"><label>Role</label><select id="takRole">${ROLES.map(r => `<option value="${esc(r)}"${cf.role === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
          </div>
          <div class="subsets"><label class="sub"><input type="checkbox" id="takMav"${cf.mav ? ' checked' : ''}>Publish drones (MAVLink)</label></div>
          <div class="subsets"><label class="sub"><input type="checkbox" id="takPing"${cf.ping ? ' checked' : ''}>Keep-alive ping</label>${MB.data.infoIcon('Sends a small message every 30 s so the server keeps the connection. It holds no position.')}</div>
          <div class="note" id="takSent"${rt.sent || rt.refused ? '' : ' hidden'}>${esc(rt.sent || rt.refused ? `Sent ${rt.sent.toLocaleString()} · refused ${rt.refused.toLocaleString()}` : '')}</div>
        </div></div>`;
      return `<details class="ds-source" id="takSource" data-src="tak"${MB.data.sourceOpen('tak') ? ' open' : ''}><summary class="ds-source-head"><h3>TAK</h3>${MB.data.dotHtml('takCount', ...this.dot())}</summary>
        <p class="note">${b ? 'Positions, markers and shapes from a TAK server. ' + esc(this.noteEnd()) : 'Live TAK works in the GenGIS desktop and Android apps. Files work here.'}</p>
        ${link}
        <div class="section"><h3>Files</h3><div class="data-item adsb-display">
          <div class="btn-row"><button type="button" class="btn small with-icon" data-act="tak-open">${MB.ICON.upload}Import TAK file</button><button type="button" class="btn small with-icon wrap" data-act="tak-export">${MB.ICON.download}Export data package</button></div>
          <div class="note">TAK events (.cot) and data packages (.zip) become objects in a layer of their own; the project's objects go out as a data package.</div>
        </div></div></details>`;
    },

    bindPanel(panel) {
      const src = panel.querySelector('#takSource');
      if (!src) return;
      src.addEventListener('click', e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        switch (b.dataset.act) {
          case 'tak-import': this.importPackage(); break;
          case 'tak-cert': this.certDialog(); break;
          case 'tak-forget': this.forget(); break;
          case 'tak-check': this.checkCert(); break;
          case 'tak-open': this.input().click(); break;
          case 'tak-export': if (MB.cot && MB.cot.exportPackage) MB.cot.exportPackage(); break;
          default: break;
        }
      });
      const item = panel.querySelector('#takItem');
      if (item) {
        const host = item.querySelector('.tak-host'), cb = item.querySelector('[data-act="tak-toggle"]');
        cb.addEventListener('change', () => {
          this.setHost(host.value);
          this.toggle();
          cb.checked = this.rt.on; item.classList.toggle('on', this.rt.on);
          this.tickStatus();
        });
        host.addEventListener('change', () => this.setHost(host.value));
        host.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); this.setHost(host.value, true); host.blur(); } });
      }
      const set = (id, fn) => { const el = panel.querySelector('#' + id); if (el) el.addEventListener('change', () => fn(el)); };
      set('takLabels', el => { this.conf().labels = el.checked; this.save(); this.applyPaneState(); });
      set('takShapes', el => { this.conf().shapes = el.checked; this.save(); this.render(); });
      // (what this device sends shows in the block's note, in the status line and in the dot: the panel is drawn
      //  again so all three say it, folded or not)
      set('takSelf', el => {
        const fields = panel.querySelector('#takSelfFields');
        this.conf().self = el.checked; this.save();
        if (fields) fields.hidden = !el.checked;
        this.applySend();
        this.tickStatus();
        MB.emit('data');
      });
      set('takMav', el => { this.conf().mav = el.checked; this.save(); this.applySend(); this.tickStatus(); MB.emit('data'); });
      set('takPing', el => {
        const cf = this.conf();
        cf.ping = el.checked; this.save();
        const b = this.bridge();
        if (b && this.live()) quiet(b.ping(this.rt.token, cf.ping));
        MB.emit('data');
      });
      set('takCallsign', el => { this.conf().callsign = text(el.value, LIM().callsign); el.value = this.conf().callsign; this.save(); });
      set('takTeam', el => { const cf = this.conf(); if (TEAMS.includes(el.value)) { cf.team = el.value; this.save(); } });
      set('takRole', el => { const cf = this.conf(); if (ROLES.includes(el.value)) { cf.role = el.value; this.save(); } });
      this.tickStatus();
    },

    // The file chooser for TAK files: one for the page, outside the panel (which is drawn anew while it is open).
    input() {
      if (this._input) return this._input;
      const el = this._input = document.createElement('input');
      el.type = 'file'; el.multiple = true; el.hidden = true;
      el.accept = '.cot,.zip,application/zip,application/xml,text/xml';
      el.addEventListener('change', () => {
        const files = Array.from(el.files || []);
        el.value = '';
        if (files.length && MB.cot && MB.cot.openFiles) MB.cot.openFiles(files);
      });
      document.body.appendChild(el);
      return el;
    },

    /* ----- the certificate dialog ----- *
     * Certificate work is in a dialog of its own: the Data panel is drawn anew whenever anything about the data
     * changes, and a password box in it would be gone mid-word. */
    certDialog() {
      const d = this.dialog();
      this.fillDialog();
      this.clearPasswords(); // never opened with a box, or a password, left from the last time
      MB.ui.openDialog(d);
    },
    clearPasswords() { if (this._dlg) ['client', 'ca'].forEach(k => this.password(k, false)); },
    dialog() {
      if (this._dlg) return this._dlg;
      const d = this._dlg = document.createElement('div');
      d.id = 'takCertDialog';
      d.className = 'modal hidden';
      // `what` names the file in each button's accessible name: two "Choose file" buttons are told apart by it.
      // The file kinds are written as they are typed (the heading itself is in capitals, and ".P12" is no extension).
      const rowHtml = (kind, label, kinds, what) => `<div class="section tak-cert-row" data-kind="${kind}">
          <h3>${esc(label)} <span class="kinds">${esc(kinds)}</span></h3>
          <div class="note" data-sum></div>
          <div class="btn-row"><button type="button" class="btn small with-icon" data-pick aria-label="Choose ${esc(what)} file">${MB.ICON.upload}Choose file</button></div>
          <div class="row adsb-row" data-pw hidden><label>Password</label><input type="password" autocomplete="off" spellcheck="false" aria-label="Password of ${esc(what)} file">${MB.iconBtn('key', 'Unlock', 'data-unlock', '', 'Unlock ' + what + ' file')}</div>
        </div>`;
      d.innerHTML = `<div class="modal-box tak-box" role="dialog" aria-modal="true" aria-labelledby="takCertTitle">${MB.modalCloseHtml}
        <h2 id="takCertTitle">TAK certificate</h2>
        ${rowHtml('client', 'Your certificate', '(.p12)', 'your certificate')}
        ${rowHtml('ca', 'Server CA', '(.p12, .pem, .crt)', 'the server CA')}
        <div class="btn-row right"><button type="button" class="btn primary with-icon" data-act="close">${MB.ICON.check}Done</button></div></div>`;
      document.body.appendChild(d);
      MB.ui.wireDialog(d);
      d.addEventListener('click', e => {
        // Done, the ✕ and the backdrop close it (MB.ui.wireDialog): no password box stays open behind them.
        if (e.target === d || e.target.closest('[data-act="close"]')) { this.clearPasswords(); return; }
        const row = e.target.closest('.tak-cert-row');
        if (!row) return;
        if (e.target.closest('[data-pick]')) this.pickCert(row.dataset.kind);
        else if (e.target.closest('[data-unlock]')) this.unlockCert(row.dataset.kind);
      });
      d.addEventListener('keydown', e => {
        if (e.key === 'Escape') { this.clearPasswords(); return; } // (the dialog closes on it, as every dialog does)
        if (e.key !== 'Enter') return;
        const row = e.target.closest('.tak-cert-row');
        if (!row || !e.target.matches('input[type="password"]')) return;
        e.preventDefault();
        this.unlockCert(row.dataset.kind);
      });
      return d;
    },
    // What is stored now, in both rows (the subject is the user's own text: written as text, never as HTML).
    fillDialog() {
      const d = this._dlg;
      if (!d) return;
      const st = this.cert || {};
      const show = (kind, line) => {
        const row = d.querySelector(`.tak-cert-row[data-kind="${kind}"]`);
        row.querySelector('[data-sum]').textContent = line || 'None yet';
      };
      show('client', st.client ? certLine(st.client) : '');
      show('ca', Array.isArray(st.ca) && st.ca.length ? st.ca.map(certLine).join(' · ') : '');
    },
    password(kind, on) {
      const d = this._dlg;
      if (!d) return null;
      const row = d.querySelector(`.tak-cert-row[data-kind="${kind}"]`), pw = row.querySelector('[data-pw]');
      pw.hidden = !on;
      const inp = pw.querySelector('input');
      if (!on) inp.value = '';
      else inp.focus();
      return inp;
    },
    async pickCert(kind) {
      const b = this.bridge();
      if (!b || this.busy) return;
      const res = await this.call(() => b.pickCert(kind));
      if (!res || res.canceled) return;
      if (res.needPassword) { this.password(kind, true); return; }
      if (res.error) { MB.toast(why(res.error), 5000); return; }
      this.password(kind, false);
      this.cert = res.state && typeof res.state === 'object' ? res.state : this.cert;
      this.fillDialog();
      MB.emit('data');
      this.again();
    },
    async unlockCert(kind) {
      const b = this.bridge(), inp = this.password(kind, true);
      if (!b || this.busy || !inp || !inp.value) return; // (a press that is ignored hands no password over)
      // read and cleared inside the call, so it is used once and kept in nothing that outlives it
      const res = await this.call(() => { const v = inp.value.slice(0, 256); inp.value = ''; return b.unlockCert(kind, v); });
      if (res && res.canceled) return; // (a dialog was open in front of it: nothing happened, and nothing is said)
      if (!res || res.error) {
        MB.toast(why(res && res.error), 5000);
        if (res && res.error === 'gone') this.password(kind, false); else inp.focus(); // nothing left to unlock
        return;
      }
      this.password(kind, false);
      this.cert = res.state && typeof res.state === 'object' ? res.state : this.cert;
      this.fillDialog();
      MB.emit('data');
      this.again();
    }
  };

})(window.MB);
