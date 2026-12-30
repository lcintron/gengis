'use strict';
// js/native.js in the Android app, with a stand-in Capacitor: the cloud sign-in bridge it makes of GenGIS's own plugin
// (android-src/CloudPlugin.java), the same calls as the desktop app's (window.gengisDesktop.cloud), the TAK link
// (android-src/TakPlugin.java), saving a file through the share sheet, and the file pickers (Android's hides what its
// accept list does not name).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js', 'native.js'), 'utf8');

// A stand-in page: elements enough for an <input type=file>, a label, and clicks that reach the document. Its own
// classes each time, so one load never patches another's HTMLInputElement.
function makeDom() {
  class El {
    constructor(tag) { this.tagName = tag; this.attrs = {}; this.kids = []; this.parent = null; this.clicks = []; }
    click() { this.clicks.push(this.getAttribute('accept') || ''); } // (as in a page: click comes from HTMLElement, not from the input)
    setAttribute(n, v) { this.attrs[n] = String(v); }
    getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
    hasAttribute(n) { return Object.hasOwn(this.attrs, n); }
    removeAttribute(n) { delete this.attrs[n]; }
    append(kid) { kid.parent = this; this.kids.push(kid); return kid; }
    matches(sel) { return sel.split(',').map(s => s.trim()).some(s => s === 'label' ? this.tagName === 'LABEL' : this.tagName === 'INPUT' && this.type === 'file'); }
    closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
    querySelector(sel) { for (const k of this.kids) { if (k.matches(sel)) return k; const f = k.querySelector(sel); if (f) return f; } return null; }
  }
  class HTMLInputElement extends El {
    constructor(type, accept) { super('INPUT'); this.type = type; if (accept != null) this.accept = accept; }
    get accept() { return this.getAttribute('accept') || ''; }
    set accept(v) { this.setAttribute('accept', v); }
  }
  const ids = new Map(), listeners = [];
  const document = {
    documentElement: { classList: { add() {} } }, querySelectorAll: () => [], getElementById: id => ids.get(id) || null,
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture })
  };
  return { El, HTMLInputElement, document, ids,
    input: (type, accept) => new HTMLInputElement(type, accept),
    label: (htmlFor) => { const l = new El('LABEL'); if (htmlFor) l.htmlFor = htmlFor; return l; },
    click: target => listeners.filter(l => l.type === 'click' && l.capture).forEach(l => l.fn({ target })) };
}

function env(plugins, isApp) {
  const MB = {};
  const dom = makeDom();
  const ctx = {
    window: { MB, HTMLInputElement: dom.HTMLInputElement, Capacitor: { isNativePlatform: () => isApp !== false, getPlatform: () => 'android', Plugins: plugins } },
    document: dom.document,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' }), AbortController, setTimeout, clearTimeout, Blob, console,
    FileReader: class { readAsDataURL() { this.result = 'data:application/json;base64,e30='; Promise.resolve().then(() => this.onload()); } }
  };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  vm.runInContext('var window = this.window; var MB = window.MB;' + SRC, ctx, { filename: 'js/native.js' });
  return { MB, dom };
}
const load = (plugins, isApp) => env(plugins, isApp).MB;

test('the Android app\'s cloud bridge passes the page\'s calls to its plugin', async () => {
  const seen = [];
  const GenGISCloud = {
    signIn: async o => { seen.push(['signIn', o]); return { account: { id: 'onedrive:x@t' }, accessToken: 'at', expiresIn: 3600, kept: true }; },
    token: async o => { seen.push(['token', o]); return { accessToken: 'at2', expiresIn: 3600 }; },
    signOut: async o => { seen.push(['signOut', o]); return { ok: true }; }
  };
  const MB = load({ GenGISCloud });
  const c = MB.native.cloud;
  assert.deepEqual(Array.from(c.providers), ['onedrive', 'gdrive']);
  assert.equal((await c.signIn('onedrive')).accessToken, 'at');
  await c.signIn('gdrive', 'me@example.com');
  assert.equal((await c.token('onedrive:x@t')).accessToken, 'at2');
  assert.equal((await c.signOut('onedrive:x@t')).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [
    ['signIn', { provider: 'onedrive', hint: '' }], ['signIn', { provider: 'gdrive', hint: 'me@example.com' }],
    ['token', { accountId: 'onedrive:x@t' }], ['signOut', { accountId: 'onedrive:x@t' }]
  ]);
});

test('a plugin call that fails comes back as an error answer, as the desktop app\'s do (never a rejection)', async () => {
  const MB = load({ GenGISCloud: { signIn: async () => { throw new Error('plugin not implemented'); }, token: async () => { throw 'boom'; }, signOut: async () => ({ ok: true }) } });
  assert.deepEqual(JSON.parse(JSON.stringify(await MB.native.cloud.signIn('onedrive'))), { error: 'failed', message: 'plugin not implemented' });
  assert.deepEqual(JSON.parse(JSON.stringify(await MB.native.cloud.token('a'))), { error: 'failed', message: 'boom' });
});

test('no bridge without the plugin, and none outside the app', () => {
  assert.equal(load({}).native.cloud, undefined, 'an app built without it');
  assert.equal(load({ GenGISCloud: {} }, false).native.cloud, undefined, 'the web and desktop apps');
});

/* ---------- the TAK link (android-src/TakPlugin.java) ---------- */

// The bridge both shells give js/tak.js, call for call (the design's section 1.2). The desktop side is the same group
// in electron/preload.js; while that is being written this list stands on its own, and is checked against the group
// as soon as it is there.
const TAK_CALLS = ['available', 'state', 'importPackage', 'pickCert', 'unlockCert', 'forget', 'connect', 'disconnect',
  'confirmPin', 'send', 'ping', 'onEvents', 'onStatus'];

// The keys of a group of window.gengisDesktop, read out of electron/preload.js; null when it has no such group.
function preloadGroup(name) {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const at = src.search(new RegExp('^\\s*' + name + ': \\{', 'm'));
  if (at < 0) return null;
  let depth = 0, end = at;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) { end = i; break; }
  }
  return [...src.slice(at, end).matchAll(/^\s{4}(\w+):/gm)].map(m => m[1]);
}

// (what comes back is made inside the loaded module's own context: compared as plain data, as the cloud tests do)
const plain = o => JSON.parse(JSON.stringify(o));

function takPlugin() {
  const seen = [], listeners = {};
  const answer = { ok: true };
  const GenGISTak = {
    addListener: (name, fn) => { listeners[name] = fn; return { remove() {} }; }
  };
  for (const m of TAK_CALLS) {
    if (m === 'available' || m === 'onEvents' || m === 'onStatus') continue;
    GenGISTak[m] = async o => { seen.push([m, o]); return answer; };
  }
  return { GenGISTak, seen, listeners };
}

test('the Android app\'s TAK bridge has the calls of the desktop app\'s, and no others', () => {
  const t = takPlugin();
  const tak = load({ GenGISTak: t.GenGISTak }).native.tak;
  assert.equal(tak.available, true);
  assert.deepEqual(Object.keys(tak).sort(), TAK_CALLS.slice().sort());
  assert.deepEqual(preloadGroup('mavlink'), ['open', 'close', 'onData', 'onStatus'], 'a group of preload.js is read like this');
  const desktop = preloadGroup('tak');
  if (desktop) assert.deepEqual(desktop.slice().sort(), TAK_CALLS.slice().sort(), 'electron/preload.js names the same calls');
  for (const m of TAK_CALLS) if (m !== 'available') assert.equal(typeof tak[m], 'function', m);
});

test('the TAK bridge passes the page\'s arguments to the plugin, in the order both shells take them', async () => {
  const t = takPlugin();
  const tak = load({ GenGISTak: t.GenGISTak }).native.tak;
  await tak.state();
  await tak.importPackage();
  await tak.pickCert('ca');
  await tak.unlockCert('client', 'atakatak');
  await tak.forget();
  await tak.connect(7, '192.168.1.20', 8089);
  await tak.disconnect(7);
  await tak.confirmPin('192.168.1.20', 8089);
  await tak.send(7, { uid: 'u', type: 'a-f-G-U-C' });
  await tak.ping(7, 1);
  assert.deepEqual(plain(t.seen), [
    ['state', {}], ['importPackage', {}],
    ['pickCert', { kind: 'ca' }], ['unlockCert', { kind: 'client', password: 'atakatak' }], ['forget', {}],
    ['connect', { token: 7, host: '192.168.1.20', port: 8089 }], ['disconnect', { token: 7 }],
    ['confirmPin', { host: '192.168.1.20', port: 8089 }],
    ['send', { token: 7, wire: { uid: 'u', type: 'a-f-G-U-C' } }], ['ping', { token: 7, on: true }]
  ]);
});

test('the Android link makes a keystore key only to store something, and never to answer the page', () => {
  // The page asks for the state at every start, TAK user or not: that must not leave a key in Android's keystore
  // for an app the user only ever drew maps with (electron/tak.js keeps to the same rule with safeStorage).
  const java = fs.readFileSync(path.join(ROOT, 'android-src', 'TakPlugin.java'), 'utf8');
  assert.match(java, /private static SecretKey key\(boolean make\)/, 'the key is made on demand only');
  assert.match(java, /if \(!make\) return null;/);
  assert.deepEqual(java.match(/key\(true\)/g), ['key(true)'], 'one place makes it');
  assert.match(java, /Cipher\.ENCRYPT_MODE, key\(true\)/, 'and that is where something is being stored');
  assert.match(java, /SecretKey k = key\(false\);\r?\n\s*if \(k == null\) return null;/, 'reading makes none');
  assert.doesNotMatch(java, /canEncrypt/, 'and nothing asks the keystore whether it could encrypt');
  const state = /private JSObject stateObject\(\) \{[\s\S]*?\n {4}\}/.exec(java)[0];
  assert.doesNotMatch(state, /key\(|KeyStore|encrypt/, 'what the page is told is read from what is stored');
  assert.deepEqual([...state.matchAll(/o\.put\("(\w+)"/g)].map(m => m[1]), ['client', 'ca', 'kept']);
  assert.match(java, /if \(ks\.containsAlias\(KEY_ALIAS\)\) ks\.deleteEntry\(KEY_ALIAS\);/, 'Forget takes the key with it');
  // and a fingerprint belongs to a server by its name in lower case, as on the desktop (pinKey there)
  assert.match(java, /private static String pinKey\(String host, int port\)[\s\S]{0,160}toLowerCase\(java\.util\.Locale\.ROOT\)\) \+ ":" \+ port;/);
  assert.doesNotMatch(java, /host \+ ":" \+ port|l\.host \+ ":" \+ l\.port/, 'and nothing builds that key by hand');
});

test('a TAK call that fails is an { error: "failed" } answer with no message from the plugin in it', async () => {
  const t = takPlugin();
  t.GenGISTak.connect = async () => { throw new Error('/data/user/0/app/files/client.p12 is not a PKCS12 file'); };
  t.GenGISTak.send = async () => { throw 'boom'; };
  const tak = load({ GenGISTak: t.GenGISTak }).native.tak;
  const failed = await tak.connect(1, 'takserver', 8089);
  assert.deepEqual(plain(failed), { error: 'failed' }, 'no path and no message cross the bridge');
  assert.deepEqual(plain(await tak.send(1, {})), { error: 'failed' });
});

test('TAK events and status reach the page with their token, and a batch that says nothing is still an answer', () => {
  const t = takPlugin();
  const tak = load({ GenGISTak: t.GenGISTak }).native.tak;
  const events = [], status = [];
  tak.onEvents((token, list, dropped) => events.push([token, list, dropped]));
  tak.onStatus((token, st) => status.push([token, st]));
  t.listeners.events({ token: 3, events: ['<event uid="a"></event>'], dropped: 2 });
  t.listeners.events({ token: 3 });
  t.listeners.status({ token: 3, status: { state: 'closed', code: 'NAME_MISMATCH', peer: { fingerprint: 'AA:BB' } } });
  t.listeners.status({});
  assert.deepEqual(plain(events), [[3, ['<event uid="a"></event>'], 2], [3, [], 0]]);
  assert.deepEqual(plain(status[0]), [3, { state: 'closed', code: 'NAME_MISMATCH', peer: { fingerprint: 'AA:BB' } }]);
  // an event or a status the plugin sent with nothing in it still reaches the page, which ignores a token it does not know
  assert.equal(status.length, 2);
  assert.equal(status[1][0], undefined);
  assert.deepEqual(plain(status[1][1]), {});
});

test('no TAK bridge without the plugin, and none outside the app (the page then has files only)', () => {
  assert.equal(load({}).native.tak, undefined, 'an app built without it');
  assert.equal(load({ GenGISTak: { state: async () => ({}) } }, false).native.tak, undefined, 'the web and desktop apps');
});

/* ---------- saving a file: the share sheet ---------- */
const files = () => {
  const written = [], shared = [];
  const Filesystem = { writeFile: async o => { written.push(o); return { uri: 'file:///cache/' + o.path }; } };
  const Share = { share: async o => { shared.push(o); } };
  return { written, shared, Filesystem, Share };
};

test('a file saved in the app is written and shared, and says so once the share sheet has answered', async () => {
  const f = files(), MB = load({ Filesystem: f.Filesystem, Share: f.Share }), toasts = [];
  MB.toast = t => toasts.push(t);
  assert.equal(await MB.download('My map.gengis', '{"a":1}'), true);
  assert.equal(f.written[0].path, 'My map.gengis');
  assert.equal(f.written[0].directory, 'CACHE');
  assert.equal(f.shared[0].url, 'file:///cache/My map.gengis');
  assert.deepEqual(toasts, [], 'the page says "saved", not this');
});

test('a share sheet that was cancelled answers false and says nothing; one that failed says why', async () => {
  const f = files(), toasts = [];
  const MB = load({ Filesystem: f.Filesystem, Share: f.Share });
  MB.toast = t => toasts.push(t);
  f.Share.share = async () => { throw new Error('Share canceled'); };
  assert.equal(await MB.download('map.gengis', '{}'), false);
  assert.deepEqual(toasts, [], 'a cancel is not a failure');
  f.Share.share = async () => { throw new Error('no app can take it'); };
  assert.equal(await MB.download('map.gengis', '{}'), false);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Could not save "map\.gengis": no app can take it/);
});

/* ---------- picking files ---------- */
test('in the app a file picker is opened without its accept list, so Android shows .gengis, .shp and .bbl files', () => {
  const { dom } = env({});
  const open = dom.input('file', '.gengis,.json,.geojson,application/json,application/geo+json');
  open.click();
  assert.equal(open.accept, '', 'the accept attribute is gone before the picker opens');
  assert.deepEqual(open.clicks, [''], 'and the input is still clicked (the picker opens)');
  const imports = dom.input('file', '.kml,.kmz,.shp,.dbf,.prj,.cpg,.shx,.zip');
  imports.setAttribute('capture', 'environment');
  imports.click();
  assert.equal(imports.accept, '');
  assert.equal(imports.getAttribute('capture'), 'environment', 'asking Android for a camera is left alone');
});

test('only the image picker keeps its filter; every other picker, map sources included, opens without one', () => {
  const { dom } = env({});
  const svg = dom.input('file', '.svg,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif');
  const was = svg.accept;
  svg.click();
  assert.equal(svg.accept, was, 'MIME types and the image extensions Android maps to them: images only, still');
  assert.deepEqual(svg.clicks, [was]);
  const any = dom.input('file', 'image/*');
  any.click();
  assert.equal(any.accept, 'image/*');
  // the page's own two pickers, as index.html writes them
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const acceptOf = id => (new RegExp('<input type="file" id="' + id + '"[^>]*accept="([^"]*)"').exec(html) || [])[1];
  const open = dom.input('file', acceptOf('fileOpen'));
  open.click();
  assert.equal(open.accept, '', '.gengis is an extension Android has no type for');
  const up = dom.input('file', acceptOf('svgUpload'));
  up.click();
  assert.equal(up.accept, acceptOf('svgUpload'), 'the image picker keeps its own list');
  // map sources (js/mapsources.js): Android calls a zip application/x-zip-compressed or application/octet-stream as
  // readily as application/zip, so a filter there would grey the file out
  const maps = fs.readFileSync(path.join(ROOT, 'js', 'mapsources.js'), 'utf8');
  const list = (/input\.accept = '([^']*)'/.exec(maps) || [])[1];
  assert.ok(list, 'the map-source picker\'s accept');
  const ms = dom.input('file', list);
  ms.click();
  assert.equal(ms.accept, '', 'the map-source picker opens without its accept');
  assert.deepEqual(ms.clicks, ['']);
});

test('a picker opened by its label loses its accept too, and nothing else is touched', () => {
  const { dom } = env({});
  const inp = dom.input('file', '.bbl,.bfl');
  dom.ids.set('bfOpen', inp);
  dom.click(dom.label('bfOpen'));
  assert.equal(inp.accept, '', 'a label with for=');
  const wrapping = dom.label(), inside = dom.input('file', '.kml,.kmz,application/vnd.google-earth.kml+xml');
  wrapping.append(inside);
  dom.click(inside); // the click starts at the input inside the label
  assert.equal(inside.accept, '');
  const text = dom.input('text', 'nonsense');
  text.click();
  dom.click(text);
  assert.equal(text.accept, 'nonsense', 'only file inputs');
});

test('outside the app every picker keeps its accept list (the browser and the desktop app honour it)', () => {
  const { dom } = env({}, false);
  const inp = dom.input('file', '.gengis,.json');
  inp.click();
  assert.equal(inp.accept, '.gengis,.json');
  assert.deepEqual(inp.clicks, ['.gengis,.json']);
});

/* ---------- the back button ---------- */
test('back closes the long-press menu, then an open flyout, and only then puts the app away', () => {
  let back = null, away = 0;
  const App = { addListener: (name, fn) => { if (name === 'backButton') back = fn; }, minimizeApp: () => { away++; } };
  const MB = load({ App });
  let menu = true, flyout = true;
  MB.contextMenu = { isOpen: () => menu, hide: () => { menu = false; } };
  MB.closeFlyout = () => { const was = flyout; flyout = false; return was; };
  back();
  assert.deepEqual([menu, flyout, away], [false, true, 0], 'the menu lies on top');
  back();
  assert.deepEqual([menu, flyout, away], [false, false, 0], 'the terrain or shapes menu');
  back();
  assert.equal(away, 1, 'nothing left to close');
});
