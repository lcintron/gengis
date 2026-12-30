'use strict';
// The desktop app's live TAK link (electron/tak.js), in Node with a stand-in Electron and a stand-in TAK server
// (tests/support/faketak.js) on 127.0.0.1 with certificates made at test time: the IPC gate, the connection
// package, the chain and name checks, the fingerprint step and the pin, the framing of the stream with its caps,
// the events this process writes for the page, and that no password, path or key is ever in a reply or on disk.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(__dirname, '.tmp-tak-')); // (a folder of this run's own; removed afterwards)
const handlers = {};
let encryption = true, packaged = false, backend = 'kwallet5';
const dialogCalls = [], secret = []; // (secret: every call made to the system's secret store)
let openAnswer = () => ({ canceled: true }), messageAnswer = () => ({ response: 1 });
const electron = {
  app: { getPath: () => TMP, get isPackaged() { return packaged; } },
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: (ch, fn) => { handlers[ch] = fn; } },
  dialog: {
    showOpenDialog: async (win, o) => { dialogCalls.push({ kind: 'open', o }); return openAnswer(o); },
    showMessageBox: async (win, o) => { dialogCalls.push({ kind: 'message', o }); return messageAnswer(o); }
  },
  // every call of it is written down: on Linux and macOS asking the system's secret store anything at all can put
  // a keyring or Keychain prompt in front of the user, so a device with no TAK certificate must ask it nothing
  safeStorage: {
    isEncryptionAvailable: () => { secret.push('isEncryptionAvailable'); return encryption; },
    getSelectedStorageBackend: () => { secret.push('getSelectedStorageBackend'); return backend; },
    encryptString: s => { secret.push('encryptString'); return Buffer.from('ENC(' + Buffer.from(s).toString('hex') + ')'); },
    decryptString: b => { secret.push('decryptString'); return Buffer.from(/^ENC\((.*)\)$/.exec(b.toString())[1], 'hex').toString(); }
  },
  BrowserWindow: { fromWebContents: () => null },
  shell: {}, net: {}
};
const load = Module._load;
Module._load = function (req) { if (req === 'electron') return electron; return load.apply(this, arguments); };
const tak = require('../electron/tak');
const files = require('../electron/files');
Module._load = load;
const T = tak._test;
const certs = require('./support/certs');
const faketak = require('./support/faketak');

tak.register();
test.after(() => { T.reset(); fs.rmSync(TMP, { recursive: true, force: true }); });

/* ---------- a stand-in page ---------- */
let nextId = 1, nextToken = 1;
const allSent = []; // every message any page was sent, for the test that looks for secrets
function fakeWc() {
  const frame = { url: files.APP_PAGE };
  const wc = {
    id: nextId++, mainFrame: frame, sent: [], events: [], dead: false, listeners: {},
    isDestroyed: () => wc.dead,
    send: (...a) => { wc.sent.push(a); allSent.push(a); if (a[0] === 'tak:events') wc.events.push(a); },
    on: (ev, fn) => { wc.listeners[ev] = fn; },
    once: (ev, fn) => { wc.listeners[ev] = fn; }
  };
  return wc;
}
const call = (channel, wc, arg) => handlers[channel]({ senderFrame: wc.mainFrame, sender: wc }, arg);
const sleep = ms => new Promise(res => setTimeout(res, ms));
async function until(fn, why) {
  for (let i = 0; i < 1500; i++) { const v = fn(); if (v) return v; await sleep(10); }
  throw new Error('timed out waiting for ' + why);
}
const statusOf = (wc, token) => until(() => (wc.sent.find(s => s[0] === 'tak:status' && s[1] === token) || [])[2], 'a status for ' + token);

// Everything the page is ever told, so that one test can check all of it for secrets at the end.
const replies = [];
async function ask(channel, wc, arg) { const r = await call(channel, wc, arg); replies.push(r); return r; }

let store = '';
function freshStore(name) {
  store = path.join(TMP, name + '.json');
  T.reset();
  T.set({ file: store, encryption: electron.safeStorage, dialog: electron.dialog, now: () => Date.now() });
  encryption = true; packaged = false; backend = 'kwallet5';
  dialogCalls.length = 0;
  try { fs.unlinkSync(store); } catch (e) { /* not there */ }
}
const onDisk = () => { try { return fs.readFileSync(store, 'utf8'); } catch (e) { return ''; } };

// The certificates, as the page's "Certificate" modal would leave them.
function keep(pki, who) {
  const source = who || pki;
  assert.deepEqual(T.keepCa([pki.root.certDer]), { ok: true });
  assert.deepEqual(T.keepClient([source.client.certDer, source.root ? source.root.certDer : pki.root.certDer], source.client.keyDer), { ok: true });
}
async function connect(wc, server, host) {
  const token = nextToken++;
  const r = await ask('tak:connect', wc, { token, host: host || '127.0.0.1', port: server.port });
  assert.deepEqual(r, { ok: true });
  return { token, status: await statusOf(wc, token) };
}

// A connection package, as an administrator hands it out.
async function packageFile(pki, o) {
  const opts = o || {};
  const password = opts.password == null ? 'atakatak' : opts.password;
  const named = opts.named == null ? password : opts.named;
  const client = await certs.p12({ certs: [pki.client.certDer, pki.root.certDer], key: pki.client.keyDer, password, legacy: opts.legacy !== false });
  const trust = await certs.p12({ certs: [pki.root.certDer], nokeys: true, password, legacy: opts.legacy !== false });
  const pref = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><preferences><preference version="1" name="cot_streams">'
    + '<entry key="count" class="class java.lang.Integer">1</entry>'
    + '<entry key="description0" class="class java.lang.String">' + (opts.name || 'Test TAK &amp; Co') + '</entry>'
    + '<entry key="connectString0" class="class java.lang.String">' + (opts.connect || '127.0.0.1:8089:ssl') + '</entry>'
    + '<entry key="caLocation0" class="class java.lang.String">cert/truststore-root.p12</entry>'
    + '<entry key="certificateLocation0" class="class java.lang.String">cert/user1.p12</entry>'
    + '<entry key="caPassword0" class="class java.lang.String">' + named + '</entry>'
    + '<entry key="clientPassword0" class="class java.lang.String">' + named + '</entry>'
    + '</preference></preferences>';
  const zip = certs.zip([
    { name: 'MANIFEST/manifest.xml', data: Buffer.from('<MissionPackageManifest version="2"><Contents/></MissionPackageManifest>') },
    { name: 'cert/config.pref', data: Buffer.from(pref) },
    { name: 'cert/user1.p12', data: client },
    { name: 'cert/truststore-root.p12', data: trust }
  ]);
  const file = path.join(TMP, 'package-' + crypto.randomBytes(3).toString('hex') + '.zip');
  fs.writeFileSync(file, zip);
  return file;
}

/* ---------- the gate ---------- */
test('only the app\'s own page in the main frame may ask, and every argument is checked', async () => {
  freshStore('gate');
  const wc = fakeWc();
  const frame = { url: files.APP_PAGE };
  const evil = { senderFrame: { url: 'https://evil.example/' }, sender: { mainFrame: { url: 'https://evil.example/' } } };
  const framed = { senderFrame: { url: files.APP_PAGE }, sender: { mainFrame: frame } }; // the right address, another frame
  const channels = ['tak:state', 'tak:import', 'tak:pick-cert', 'tak:unlock-cert', 'tak:forget', 'tak:connect', 'tak:disconnect', 'tak:confirm-pin', 'tak:send', 'tak:ping'];
  for (const ch of channels) {
    await assert.rejects(handlers[ch](evil, {}), /not allowed/, ch);
    await assert.rejects(handlers[ch](framed, {}), /not allowed/, ch);
  }
  assert.equal((await call('tak:connect', wc, { token: 1, host: '127.0.0.1', port: 0 })).error, 'bad_request');
  assert.equal((await call('tak:connect', wc, { token: 0, host: '127.0.0.1', port: 8089 })).error, 'bad_request');
  assert.equal((await call('tak:connect', wc, { token: 1, host: 'not a host', port: 8089 })).error, 'bad_request');
  for (const host of ['takserver:8089', 'fe80::1%eth0', 'a:b', '[::1]', 'http://takserver', '127.0.0.1:8089', '']) { // a colon, but no IPv6 address
    assert.equal((await call('tak:connect', wc, { token: 1, host, port: 8089 })).error, 'bad_request', JSON.stringify(host));
  }
  assert.deepEqual(await call('tak:connect', wc, { token: 1, host: '::1', port: 8089 }), { ok: true }, 'a real IPv6 address is one');
  await call('tak:disconnect', wc, 1);
  assert.equal((await call('tak:connect', wc, { token: 1, host: '127.0.0.1', port: 65536 })).error, 'bad_request');
  assert.equal((await call('tak:pick-cert', wc, { kind: 'both' })).error, 'bad_request');
  assert.equal((await call('tak:unlock-cert', wc, { kind: 'client', password: 'x'.repeat(257) })).error, 'bad_request');
  assert.equal((await call('tak:ping', wc, { token: 1, on: 'yes' })).error, 'bad_request');
  assert.equal((await call('tak:send', wc, { wire: {} })).error, 'bad_request');
  assert.deepEqual(await call('tak:state', wc), { client: null, ca: [], kept: false });
});

test('a device with no TAK certificate never touches the system\'s secret store', async () => {
  // The page asks for the state at every start, TAK user or not. On Linux and macOS a question to the secret
  // store can bring up a keyring or Keychain prompt, so nothing here may ask it anything until something is
  // really stored - and after Forget, nothing may ask again.
  freshStore('untouched');
  const wc = fakeWc();
  secret.length = 0;
  assert.deepEqual(await call('tak:state', wc), { client: null, ca: [], kept: false }, 'nothing is stored');
  assert.deepEqual(secret, [], 'and the secret store was not asked anything');
  // the rest of a start with nothing set up: the switch is on from an earlier session, and the link says what is missing
  await call('tak:connect', wc, { token: 1, host: '127.0.0.1', port: 8089 });
  assert.equal((await statusOf(wc, 1)).code, 'NO_CERT');
  assert.deepEqual(secret, [], 'a connection with no certificate asks it nothing either');
  // a certificate is imported: now it is used, and only now
  const pki = certs.pki({ san: [] });
  const file = await packageFile(pki);
  openAnswer = () => ({ canceled: false, filePaths: [file] });
  assert.equal((await ask('tak:import', wc)).ok, true);
  assert.ok(secret.length > 0, 'storing one goes through the system: ' + secret.join(', '));
  secret.length = 0;
  assert.equal((await call('tak:state', wc)).kept, true, 'and it is read back to say so');
  assert.deepEqual(secret, ['decryptString'], 'by reading the one record, nothing more');
  // Forget, and the store is left alone again
  await ask('tak:forget', wc);
  secret.length = 0;
  assert.deepEqual(await call('tak:state', wc), { client: null, ca: [], kept: false });
  assert.deepEqual(secret, [], 'after Forget nothing asks it anything again');
});

/* ---------- the connection package ---------- */
test('a connection package: the certificates stay here, the page gets summaries and the address', async () => {
  freshStore('package');
  const wc = fakeWc();
  const pki = certs.pki({ san: [] });
  const file = await packageFile(pki, { connect: '192.168.1.20:8089:ssl' });
  openAnswer = () => ({ canceled: false, filePaths: [file] });
  const r = await ask('tak:import', wc);
  assert.equal(r.ok, true);
  assert.equal(r.host, '192.168.1.20');
  assert.equal(r.port, 8089);
  assert.equal(r.name, 'Test TAK & Co');
  assert.equal(r.state.client.subject, 'user1');
  assert.equal(r.state.client.fingerprint, pki.client.fingerprint);
  assert.equal(r.state.ca.length, 1);
  assert.equal(r.state.ca[0].subject, 'GenGIS Test Root CA');
  assert.equal(r.state.kept, true);
  assert.deepEqual(Object.keys(r.state.client).sort(), ['fingerprint', 'issuer', 'subject', 'validTo']);
  // the link can be made with what was imported
  assert.ok(T.credentials().certPem.startsWith('-----BEGIN CERTIFICATE'));
  // nothing of the file itself crossed, and nothing readable is on disk
  const text = JSON.stringify(r);
  ['atakatak', TMP, 'BEGIN', 'PRIVATE'].forEach(secret => assert.ok(!text.includes(secret), 'reply holds ' + secret));
  assert.ok(!onDisk().includes('PRIVATE KEY'), 'the store holds no key in clear');
  assert.ok(!onDisk().includes(pki.client.certPem.split('\n')[1]), 'nor the client certificate in clear');
  const saved = JSON.parse(onDisk());
  assert.ok(Buffer.from(saved.client.enc, 'base64').toString('latin1').startsWith('ENC('), 'the client went through the system\'s encryption');
  assert.ok(onDisk().includes('BEGIN CERTIFICATE'), 'the CA is public and kept as it is');
  assert.deepEqual(await ask('tak:forget', wc), { ok: true });
  assert.deepEqual(await call('tak:state', wc), { client: null, ca: [], kept: false });

  // a canceled dialog, a package that is not TLS, and one that is not a package at all
  openAnswer = () => ({ canceled: true });
  assert.deepEqual(await ask('tak:import', wc), { canceled: true });
  const plain = await packageFile(pki, { connect: '127.0.0.1:8087:tcp' });
  openAnswer = () => ({ canceled: false, filePaths: [plain] });
  assert.deepEqual(await ask('tak:import', wc), { error: 'not_tls' });
  const junk = path.join(TMP, 'junk.zip');
  fs.writeFileSync(junk, Buffer.alloc(300, 7));
  openAnswer = () => ({ canceled: false, filePaths: [junk] });
  assert.deepEqual(await ask('tak:import', wc), { error: 'bad_file' });
});

test('a package brings both files or neither: a bad client certificate changes nothing', async () => {
  freshStore('both');
  const wc = fakeWc();
  const good = certs.pki({ san: [] });
  keep(good); // what is already stored, and must still be there afterwards
  const was = JSON.stringify(await call('tak:state', wc));
  const expired = certs.pki({ san: [], expiredClient: true });
  for (const o of [{ pki: expired }, { pki: certs.pki({ san: [] }), password: 'a-password-of-its-own', named: 'wrong' }]) {
    const file = await packageFile(o.pki, { password: o.password, named: o.named });
    openAnswer = () => ({ canceled: false, filePaths: [file] });
    const r = await ask('tak:import', wc);
    assert.ok(r.error === 'expired' || r.error === 'bad_password', 'it says what is wrong: ' + JSON.stringify(r));
    assert.equal(JSON.stringify(await call('tak:state', wc)), was, 'nothing was replaced');
    assert.equal(T.credentials().summary.fingerprint, good.client.fingerprint, 'the old certificate still works');
  }
});

test('the dialogs: one at a time per window, and a file that needs a password is let go after a few tries', async () => {
  freshStore('dialogs');
  const wc = fakeWc(), other = fakeWc();
  const pki = certs.pki({ san: [] });
  const file = await packageFile(pki);
  // a dialog that stays open: the next call from the same window is answered as a cancel, another window is not
  const open = [];
  T.set({ dialog: { showOpenDialog: () => new Promise(res => open.push(res)), showMessageBox: electron.dialog.showMessageBox } });
  const first = ask('tak:import', wc);
  await until(() => open.length === 1, 'the dialog to open');
  assert.deepEqual(await ask('tak:import', wc), { canceled: true }, 'the second ask is answered, not stacked');
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'ca' }), { canceled: true });
  assert.equal(open.length, 1, 'and no second dialog was opened');
  const othersTurn = ask('tak:pick-cert', other, { kind: 'ca' });
  await until(() => open.length === 2, 'another window to be let in');
  open[1]({ canceled: true });
  assert.deepEqual(await othersTurn, { canceled: true });
  open[0]({ canceled: false, filePaths: [file] });
  assert.equal((await first).ok, true);
  // a page that reloads itself while its dialog is open still has only that one
  const again = [];
  T.set({ dialog: { showOpenDialog: () => new Promise(res => again.push(res)), showMessageBox: electron.dialog.showMessageBox } });
  const held = ask('tak:import', wc);
  await until(() => again.length === 1, 'the dialog to open');
  wc.listeners['did-start-navigation']({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(await ask('tak:import', wc), { canceled: true }, 'a reload does not clear the guard');
  assert.equal(again.length, 1, 'and opens no second dialog');
  again[0]({ canceled: true });
  assert.deepEqual(await held, { canceled: true });
  const third = ask('tak:import', wc);
  await until(() => again.length === 2, 'once it closed, asking opens a dialog again');
  again[1]({ canceled: true });
  assert.deepEqual(await third, { canceled: true });
  T.set({ dialog: electron.dialog });
  openAnswer = () => ({ canceled: true });

  // a certificate that needs a password: five wrong ones and the bytes are let go ('gone', not 'expired')
  freshStore('tries');
  const locked = await certs.p12({ certs: [pki.client.certDer], key: pki.client.keyDer, password: 'other-one', legacy: true });
  const lockedFile = path.join(TMP, 'tries.p12');
  fs.writeFileSync(lockedFile, locked);
  openAnswer = () => ({ canceled: false, filePaths: [lockedFile] });
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { needPassword: true });
  for (let i = 0; i < 4; i++) assert.deepEqual(await ask('tak:unlock-cert', wc, { kind: 'client', password: 'no' }), { error: 'bad_password' }, 'try ' + i);
  assert.deepEqual(await ask('tak:unlock-cert', wc, { kind: 'client', password: 'no' }), { error: 'gone' }, 'the fifth lets it go');
  assert.equal(T.pending.size, 0);
  assert.deepEqual(await ask('tak:unlock-cert', wc, { kind: 'client', password: 'other-one' }), { error: 'gone' }, 'and the right one comes too late');
  assert.deepEqual(await ask('tak:unlock-cert', fakeWc(), { kind: 'client', password: 'x' }), { error: 'gone' }, 'nothing was ever picked');

  // a hundred calls at once must not each find four tries left
  const at_once = fakeWc();
  openAnswer = () => ({ canceled: false, filePaths: [lockedFile] });
  assert.deepEqual(await ask('tak:pick-cert', at_once, { kind: 'client' }), { needPassword: true });
  const answers = await Promise.all(Array.from({ length: 100 }, () => call('tak:unlock-cert', at_once, { kind: 'client', password: 'no' })));
  const count = answers.reduce((all, r) => Object.assign(all, { [r.error]: (all[r.error] || 0) + 1 }), {});
  assert.deepEqual(count, { bad_password: 1, busy: 99 }, 'one password was tried, the rest waited their turn');
  assert.equal(T.pending.get(at_once.id).tries, 1, 'and one try was counted, not a hundred');
  // so the five still mean five: four more wrong ones, one at a time
  for (let i = 0; i < 3; i++) assert.deepEqual(await ask('tak:unlock-cert', at_once, { kind: 'client', password: 'no' }), { error: 'bad_password' });
  assert.deepEqual(await ask('tak:unlock-cert', at_once, { kind: 'client', password: 'no' }), { error: 'gone' });
  assert.equal(T.pending.size, 0, 'and the file is gone');
  assert.deepEqual(await ask('tak:unlock-cert', at_once, { kind: 'client', password: 'other-one' }), { error: 'gone' });
});

test('Forget while a file is being read wins: nothing is stored behind it', async () => {
  freshStore('forgetrace');
  const wc = fakeWc();
  const pki = certs.pki({ san: [] });
  // the dialog is answered, and Forget comes while the file is being read
  const file = await packageFile(pki);
  const locked = await certs.p12({ certs: [pki.client.certDer], key: pki.client.keyDer, password: 'other-one', legacy: true });
  const lockedFile = path.join(TMP, 'race.p12');
  fs.writeFileSync(lockedFile, locked);
  const after = () => ({ client: null, ca: [], kept: false });

  // importPackage
  openAnswer = () => { const r = { canceled: false, filePaths: [file] }; call('tak:forget', wc); return r; };
  assert.deepEqual(await ask('tak:import', wc), { canceled: true }, 'the package is not stored');
  assert.deepEqual(await call('tak:state', wc), after());
  // pickCert
  openAnswer = () => { const r = { canceled: false, filePaths: [path.join(TMP, 'ca-race.pem')] }; call('tak:forget', wc); return r; };
  fs.writeFileSync(path.join(TMP, 'ca-race.pem'), pki.root.certPem);
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'ca' }), { canceled: true });
  assert.deepEqual(await call('tak:state', wc), after());
  // a picked file that needs a password, with Forget while the known ones are being tried: nothing of it is held
  // on for an unlock afterwards
  openAnswer = () => { const r = { canceled: false, filePaths: [lockedFile] }; call('tak:forget', wc); return r; };
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { canceled: true });
  assert.equal(T.pending.size, 0, 'no bytes wait for the password of a file that was forgotten');
  assert.deepEqual(await ask('tak:unlock-cert', wc, { kind: 'client', password: 'other-one' }), { error: 'gone' });
  assert.deepEqual(await call('tak:state', wc), after());
  // unlockCert: the file is picked first, then Forget arrives while the password is being tried
  openAnswer = () => ({ canceled: false, filePaths: [lockedFile] });
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { needPassword: true });
  const unlocking = ask('tak:unlock-cert', wc, { kind: 'client', password: 'other-one' });
  await call('tak:forget', wc);
  assert.deepEqual(await unlocking, { canceled: true }, 'the certificate is not stored');
  assert.deepEqual(await call('tak:state', wc), after());
  assert.equal(T.pending.size, 0, 'and Forget let the held file go');

  // an unlock that finishes after another file was picked lets go of its own, not the new one
  openAnswer = () => ({ canceled: false, filePaths: [lockedFile] });
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { needPassword: true });
  const mine = T.pending.get(wc.id);
  const slow = ask('tak:unlock-cert', wc, { kind: 'client', password: 'no' });
  T.pending.set(wc.id, { kind: 'client', buf: Buffer.from('another file'), at: Date.now(), tries: 0, busy: false });
  assert.deepEqual(await slow, { error: 'bad_password' });
  assert.notEqual(T.pending.get(wc.id), mine, 'the one picked later is still there');
  assert.ok(T.pending.get(wc.id), 'and was not dropped by the older call');
});

test('a window may not ask to connect faster than it could use the answers', async () => {
  freshStore('connects');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  keep(pki);
  const server = await faketak.start({ pki });
  try {
    // ten go through (each replacing the one before, as one link per window means), the rest are refused here
    const codes = [], tokens = [];
    for (let i = 0; i < 14; i++) {
      const token = nextToken++;
      tokens.push(token);
      assert.deepEqual(await ask('tak:connect', wc, { token, host: '127.0.0.1', port: server.port }), { ok: true });
      const st = await statusOf(wc, token);
      codes.push(st.state === 'open' ? 'open' : st.code);
    }
    assert.deepEqual(codes, Array(10).fill('open').concat(Array(4).fill('FAILED')), 'got ' + codes.join(','));
    // the link that was running when the limit bit is still open, under the token it was made with
    const link = T.links.get(wc.id);
    assert.ok(link, 'nothing that was open was closed');
    assert.equal(link.token, tokens[9]);
    // the page holds a newer token than the link ever got: asking to disconnect with it still closes it
    await ask('tak:disconnect', wc, tokens[13]);
    assert.equal(T.links.get(wc.id), undefined, 'a token newer than the link\'s closes it');
    // another window has its own ten
    const fresh = fakeWc();
    const token = nextToken++;
    await ask('tak:connect', fresh, { token, host: '127.0.0.1', port: server.port });
    assert.equal((await statusOf(fresh, token)).state, 'open');
    await ask('tak:disconnect', fresh, token);
  } finally { await server.close(); }
});

test('config.pref is read once from front to back, entities and all', () => {
  const entry = (k, v) => '<entry key="' + k + '" class="class java.lang.String">' + v + '</entry>';
  const pref = '<preferences><preference version="1" name="cot_streams">'
    + entry('connectString0', '10.0.0.5:8089:ssl') + entry('clientPassword0', 'a&amp;b&lt;c&#39;d&#x22;e')
    + entry('description0', 'Team &amp; Co') + entry('connectString0', '1.2.3.4:1:tcp') + '</preference></preferences>';
  const got = T.prefEntries(pref);
  assert.equal(got.get('connectString0'), '10.0.0.5:8089:ssl', 'the first entry for a key wins');
  assert.equal(got.get('clientPassword0'), 'a&b<c\'d"e');
  assert.equal(got.get('description0'), 'Team & Co');
  // a file full of entries, and one far over the cap: both are read in a moment and nothing is thrown
  const started = Date.now();
  const many = '<preferences>' + entry('connectString0', '10.0.0.5:8089:ssl') + '<entry key="x">'.repeat(20000) + '</preferences>';
  assert.equal(T.prefEntries(many).get('connectString0'), '10.0.0.5:8089:ssl');
  assert.equal(T.prefEntries('x'.repeat(200000) + entry('connectString0', '1.1.1.1:1:ssl')).size, 0, 'past 64 KB is not read');
  assert.ok(Date.now() - started < 2000, 'it does not get slower the more entries there are');
  // an entry that closes itself must not swallow the one after it, and may carry its value as an attribute
  const closed = T.prefEntries('<preferences><entry key="enabled0" value="true"/>' + entry('connectString0', '9.9.9.9:8089:ssl') + '</preferences>');
  assert.equal(closed.get('enabled0'), 'true');
  assert.equal(closed.get('connectString0'), '9.9.9.9:8089:ssl', 'the next entry is still read');
  // a password is taken as it stands; everything else loses the layout's white space
  const spaced = T.prefEntries(entry('clientPassword0', '  two words  ') + entry('description0', '\n  Team  \n'));
  assert.equal(spaced.get('clientPassword0'), '  two words  ');
  assert.equal(spaced.get('description0'), 'Team');
});

test('a connection package whose passwords are not the ones it says', async () => {
  freshStore('passwords');
  const wc = fakeWc();
  const pki = certs.pki({ san: [] });
  // the entry says one thing, the files another: the default and no password at all are tried as well
  for (const [pw, named] of [['atakatak', 'wrong-one'], ['', 'wrong-one']]) {
    T.reset();
    T.set({ file: store });
    const file = await packageFile(pki, { password: pw, named });
    openAnswer = () => ({ canceled: false, filePaths: [file] });
    const r = await ask('tak:import', wc);
    assert.equal(r.ok, true, 'password ' + JSON.stringify(pw) + ': ' + JSON.stringify(r));
    assert.equal(r.state.client.subject, 'user1');
  }
});

test('what the system calls encryption but is not, and a certificate that cannot be decrypted any more', async () => {
  freshStore('backend');
  const wc = fakeWc();
  const pki = certs.pki({ san: [] });
  // Linux without a keyring: Electron says encryption is available and then uses a key out of Chromium's source
  backend = 'basic_text';
  keep(pki);
  assert.equal((await call('tak:state', wc)).kept, false, 'nothing of the client goes on disk');
  assert.ok(!onDisk().includes('"client"'));
  assert.ok(T.credentials(), 'it works for this session');
  // a real backend: it is stored, and the file is the owner's alone
  backend = 'gnome_libsecret';
  T.reset();
  T.set({ file: store });
  keep(pki);
  assert.equal((await call('tak:state', wc)).kept, true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(store).mode & 0o077, 0, 'nobody else may read it');
  // the system's key is gone (another machine, another account): the page is told there is no certificate
  const kept = JSON.parse(onDisk());
  kept.client.enc = Buffer.from('not what safeStorage wrote').toString('base64');
  fs.writeFileSync(store, JSON.stringify(kept));
  const st = await ask('tak:state', wc);
  assert.equal(st.client, null);
  assert.equal(st.kept, false);
  assert.equal(T.credentials(), null);
});

test('the two test hooks work only while the app is not packaged', async () => {
  freshStore('hooks');
  const wc = fakeWc();
  const pki = certs.pki({ san: [] });
  const file = await packageFile(pki);
  openAnswer = () => ({ canceled: true }); // the dialog would say no: only the hook can bring the package in
  process.env.GENGIS_TAK_TEST_PACKAGE = file;
  try {
    assert.equal((await ask('tak:import', wc)).ok, true, 'the hook works in a development build');
    T.reset();
    T.set({ file: store });
    packaged = true;
    assert.deepEqual(await ask('tak:import', wc), { canceled: true }, 'a packaged app ignores it');
  } finally { delete process.env.GENGIS_TAK_TEST_PACKAGE; packaged = false; }
});

/* ---------- the chain ---------- */
test('no certificate, a client certificate that has expired, and a CA that is not the server\'s', async () => {
  freshStore('chain');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    assert.equal((await connect(wc, server)).status.code, 'NO_CERT');
    keep(pki);
    // the certificate was good when it was stored; the clock moves past its end
    const later = Date.parse(new crypto.X509Certificate(pki.client.certDer).validTo) + 1000;
    T.set({ now: () => later });
    assert.equal((await connect(wc, server)).status.code, 'CLIENT_CERT_EXPIRED');
    T.set({ now: () => Date.now() });
    // the right client certificate, the wrong CA
    const other = certs.pki({ san: ['127.0.0.1'] });
    assert.deepEqual(T.keepCa([other.root.certDer]), { ok: true });
    assert.equal((await connect(wc, server)).status.code, 'UNTRUSTED');
    // a chain that leads nowhere leaves nothing to confirm: a fingerprint never stands in for the CA
    assert.equal(T.refused.size, 0);
    assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { error: 'nothing_to_confirm' });
    // the server's own CA: the link opens, the client certificate is the one it sent
    keep(pki);
    const up = await connect(wc, server);
    assert.equal(up.status.state, 'open');
    assert.equal(up.status.pinned, false);
    assert.equal(up.status.peer.fingerprint, pki.server.fingerprint);
    assert.equal(up.status.peer.subject, 'takserver');
    assert.equal(server.peers[server.peers.length - 1].cn, 'user1');
    await ask('tak:disconnect', wc, up.token);
  } finally { await server.close(); }
});

test('a server certificate that has expired says so, and is not just "untrusted"', async () => {
  freshStore('serverexpired');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'], expiredServer: true });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    assert.equal((await connect(wc, server)).status.code, 'SERVER_CERT_EXPIRED');
  } finally { await server.close(); }
});

test('a client certificate the server refuses: an alert says so, a bare close is the link breaking', async () => {
  // Whatever a server says about the client certificate reaches us as a TLS alert, and that is CLIENT_REJECTED
  // whether it comes during the handshake or (TLS 1.3) after this side already called it open.
  ['ERR_SSL_TLSV1_ALERT_UNKNOWN_CA', 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE', 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED', 'ERR_SSL_TLSV1_ALERT_DECRYPT_ERROR']
    .forEach(code => assert.equal(T.closeCode(code), 'CLIENT_REJECTED', code));
  assert.equal(T.closeCode('ERR_SSL_WRONG_VERSION_NUMBER'), 'NOT_TLS');
  assert.equal(T.closeCode('CERT_HAS_EXPIRED'), 'SERVER_CERT_EXPIRED');
  assert.equal(T.closeCode('CERT_SIGNATURE_FAILURE'), 'UNTRUSTED');
  assert.equal(T.closeCode('ERR_SOMETHING_NEW'), 'FAILED');
  assert.equal(T.closeCode('ERR_SSL_TLSV1_ALERT_HANDSHAKE_FAILURE'), 'FAILED', 'it says nothing about why');
  assert.equal(T.closeCode('CLOSED'), 'CLOSED');
  // the table is looked up by a code, and holds nothing it did not put there
  ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'].forEach(k => assert.equal(T.closeCode(k), 'FAILED', k));
  // a server certificate past its date is that, however it is worded
  assert.equal(T.closeCode('CERT_HAS_EXPIRED'), 'SERVER_CERT_EXPIRED');
  assert.equal(T.closeCode('certificate has expired'), 'FAILED', 'a message is not a code');
  assert.equal(T.closeCode('ERR_SSL_TLSV1_ALERT_CERTIFICATE_EXPIRED'), 'CLIENT_REJECTED', 'that alert is about ours');

  freshStore('rejected');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });   // the server's own CA, which we trust
  const mine = certs.pki({ san: [] });             // our certificate, from a CA the server does not know
  const server = await faketak.start({ pki });
  try {
    assert.deepEqual(T.keepCa([pki.root.certDer]), { ok: true });
    assert.deepEqual(T.keepClient([mine.client.certDer], mine.client.keyDer), { ok: true });
    const r = await connect(wc, server);
    // This server drops the connection without an alert the client can read (TLS 1.3 reports the handshake done
    // first), so what the page is told is that the link broke, never NOT_TLS or anything about certificates.
    const code = r.status.state === 'open'
      ? (await until(() => wc.sent.find(s => s[0] === 'tak:status' && s[1] === r.token && s[2].state === 'closed'), 'the close'))[2].code
      : r.status.code;
    assert.ok(['RESET', 'CLOSED'].includes(code), 'the link breaking is all this server tells us: ' + code);
    assert.equal(server.errors.length, 1, 'the server refused it');
    assert.equal(server.received.length, 0, 'nothing was sent over it');
  } finally { await server.close(); }
});

test('the fifteen seconds cover the name lookup, the connection and the handshake together', async () => {
  freshStore('timeout');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  keep(pki);
  T.set({ timeout: 400 });
  const net = require('net');
  const silent = net.createServer(() => { /* it takes the connection and never speaks TLS */ });
  await new Promise(res => silent.listen(0, '127.0.0.1', res));
  try {
    const started = Date.now();
    assert.equal((await connect(wc, { port: silent.address().port })).status.code, 'TIMEOUT');
    assert.ok(Date.now() - started < 5000, 'it gives up when the time is up');
  } finally { silent.close(); T.set({ timeout: 0 }); }
});

test('Forget takes everything, and a dialog answered after it writes nothing back', async () => {
  freshStore('forget');
  const wc = fakeWc();
  encryption = false; // the client is in memory: that has to go too
  const pki = certs.pki({ sanMatches: false, san: [] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    T.pending.set(wc.id, { kind: 'client', buf: Buffer.from('held bytes'), at: Date.now() });
    assert.equal((await connect(wc, server)).status.code, 'NAME_MISMATCH');
    assert.equal(T.refused.size, 1);
    // the dialog is open while Forget happens: its answer must not put a pin back
    let answer = null;
    T.set({ dialog: { showOpenDialog: electron.dialog.showOpenDialog, showMessageBox: () => new Promise(res => { answer = res; }) } });
    const asking = call('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port });
    await until(() => answer, 'the dialog to open');
    assert.deepEqual(await ask('tak:forget', wc), { ok: true });
    answer({ response: 0 });
    assert.deepEqual(await asking, { error: 'nothing_to_confirm' });
    assert.ok(['', '{}'].includes(onDisk().replace(/\s/g, '')), 'nothing is left in the store: ' + onDisk());
    assert.equal(T.pending.size, 0, 'the held file is gone');
    assert.equal(T.refused.size, 0, 'the certificates it remembered are gone');
    assert.equal(T.credentials(), null, 'the certificate in memory is gone');
    assert.equal(T.links.get(wc.id), undefined, 'the link is closed');
    T.set({ dialog: electron.dialog });
  } finally { await server.close(); encryption = true; }
});

test('a CA file must hold a CA, and a client file a key that belongs to its certificate', async () => {
  freshStore('files');
  const pki = certs.pki({ san: [] });
  assert.deepEqual(T.keepCa([pki.server.certDer]), { error: 'bad_file' }, 'a server certificate is not a CA');
  assert.deepEqual(T.keepClient([pki.client.certDer], pki.server.keyDer), { error: 'bad_file' }, 'the key is another one\'s');
  assert.deepEqual(T.keepClient([], pki.client.keyDer), { error: 'bad_file' });
  const expired = certs.pki({ expiredClient: true });
  assert.deepEqual(T.keepClient([expired.client.certDer], expired.client.keyDer), { error: 'expired' });
  // a PEM bundle and a DER certificate are read as well as a .p12
  const pem = await T.readCertFile(Buffer.from(pki.client.certPem + pki.client.keyPem), '');
  assert.equal(pem.certs.length, 1);
  assert.ok(pem.key);
  assert.equal((await T.readCertFile(pki.root.certDer, '')).certs.length, 1);
  assert.deepEqual(await T.readCertFile(Buffer.alloc(0), ''), { error: 'bad_file' });
  assert.deepEqual(await T.readCertFile(Buffer.alloc(2 << 20), ''), { error: 'bad_file' });
  // only the certificates that are CAs are kept, and the page is shown those same ones
  freshStore('cafilter');
  assert.deepEqual(T.keepCa([pki.root.certDer, pki.client.certDer]), { ok: true });
  const stored = JSON.parse(onDisk());
  assert.equal(stored.ca.summaries.length, 1);
  assert.equal(stored.ca.summaries[0].fingerprint, pki.root.fingerprint);
  assert.equal((stored.ca.pem.match(/BEGIN CERTIFICATE/g) || []).length, 1, 'and the socket is given the same one');
  // a file that cannot be read at all is not "too large"
  const gone = fakeWc();
  openAnswer = () => ({ canceled: false, filePaths: [path.join(TMP, 'not-here-at-all.p12')] });
  assert.deepEqual(await ask('tak:pick-cert', gone, { kind: 'ca' }), { error: 'bad_file' });
  // a file that is neither: it says so at once, rather than asking for a password it has no use for
  const wc = fakeWc();
  const notACert = path.join(TMP, 'notes.txt');
  fs.writeFileSync(notACert, 'These are my notes, not a certificate.\n');
  openAnswer = () => ({ canceled: false, filePaths: [notACert] });
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { error: 'bad_file' });
  assert.equal(T.pending.size, 0, 'nothing of it is held');
  // one that needs a password is held for the unlock, and a wrong one says just that
  const locked = await certs.p12({ certs: [pki.client.certDer], key: pki.client.keyDer, password: 'other-one', legacy: true });
  const lockedFile = path.join(TMP, 'locked.p12');
  fs.writeFileSync(lockedFile, locked);
  openAnswer = () => ({ canceled: false, filePaths: [lockedFile] });
  assert.deepEqual(await ask('tak:pick-cert', wc, { kind: 'client' }), { needPassword: true });
  assert.equal(T.pending.size, 1);
  assert.deepEqual(await ask('tak:unlock-cert', wc, { kind: 'client', password: 'wrong' }), { error: 'bad_password' });
  const unlocked = await ask('tak:unlock-cert', wc, { kind: 'client', password: 'other-one' });
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.state.client.subject, 'user1');
  assert.equal(T.pending.size, 0, 'the bytes are let go once they are used');
});

/* ---------- the name, the fingerprint and the pin ---------- */
test('a name that does not match: the page is told, the fingerprint is confirmed here, then it opens', async () => {
  freshStore('pin');
  const wc = fakeWc();
  const pki = certs.pki({ sanMatches: false, san: [] }); // CN=takserver only, as makeCert.sh writes it
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { error: 'nothing_to_confirm' });
    const first = await connect(wc, server);
    assert.equal(first.status.code, 'NAME_MISMATCH');
    assert.equal(first.status.peer.fingerprint, pki.server.fingerprint);
    assert.equal(first.status.peer.subject, 'takserver');
    // the dialog is this process's own, and says what it is about without naming any file
    messageAnswer = () => ({ response: 1 });
    assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { canceled: true });
    const box = dialogCalls.filter(c => c.kind === 'message').pop().o;
    assert.equal(box.message, 'This server\'s certificate is for another name.');
    assert.match(box.detail, new RegExp('Server: 127\\.0\\.0\\.1:' + server.port));
    assert.ok(box.detail.includes(pki.server.fingerprint));
    assert.deepEqual(box.buttons, ['Trust this server', 'Cancel']);
    assert.equal(box.defaultId, 1);
    assert.ok(!box.detail.includes(TMP) && !box.detail.includes('atakatak'));
    // saying yes pins it, and the next connection opens
    messageAnswer = () => ({ response: 0 });
    assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { ok: true });
    const second = await connect(wc, server);
    assert.equal(second.status.state, 'open');
    assert.equal(second.status.pinned, true);
    await ask('tak:disconnect', wc, second.token);
    // the pin is on disk as a fingerprint, nothing else
    assert.match(onDisk(), new RegExp('"127.0.0.1:' + server.port + '": ?"' + pki.server.fingerprint + '"'));
  } finally { await server.close(); }
});

test('a certificate that is not the pinned one stops the link; the pin never replaces the CA', async () => {
  freshStore('pinchanged');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const before = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
    T.keepPin('127.0.0.1', server.port, before);
    const changed = await connect(wc, server);
    assert.equal(changed.status.code, 'PIN_CHANGED');
    assert.equal(changed.status.peer.fingerprint, pki.server.fingerprint);
    // a certificate that changed has its own words, and both fingerprints are shown
    messageAnswer = () => ({ response: 1 });
    assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { canceled: true });
    const box = dialogCalls.filter(c => c.kind === 'message').pop().o;
    assert.equal(box.message, 'This server\'s certificate is not the one you trusted before.');
    assert.equal(box.detail, 'Server: 127.0.0.1:' + server.port + '\nCertificate: takserver\nSHA-256: ' + pki.server.fingerprint
      + '\nBefore: ' + before + '\n\nTrust it only if your TAK administrator tells you it was replaced.');
    assert.deepEqual(box.buttons, ['Trust this server', 'Cancel']);
    assert.equal(box.defaultId, 1);
    // the real fingerprint, but a chain that does not lead to the user's CA: still refused
    const other = certs.pki({ san: ['127.0.0.1'], serverCn: 'takserver' });
    const rogue = await faketak.start({ pki: Object.assign({}, other, { client: pki.client }), requireClient: false });
    T.keepPin('127.0.0.1', rogue.port, other.server.fingerprint);
    assert.equal((await connect(wc, rogue)).status.code, 'UNTRUSTED');
    await rogue.close();
  } finally { await server.close(); }
});

test('the fingerprint hook stands in for the dialog, and only while the app is not packaged', async () => {
  freshStore('pinhook');
  const wc = fakeWc();
  const pki = certs.pki({ sanMatches: false, san: [] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    assert.equal((await connect(wc, server)).status.code, 'NAME_MISMATCH');
    process.env.GENGIS_TAK_TEST_PIN = 'AA:BB';
    try {
      assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { canceled: true }, 'the wrong fingerprint is not trusted');
      process.env.GENGIS_TAK_TEST_PIN = pki.server.fingerprint;
      assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { ok: true });
      assert.equal(dialogCalls.filter(c => c.kind === 'message').length, 0, 'no dialog was shown');
      assert.equal(T.refused.size, 0, 'once it is the pin there is nothing left to confirm');
      // a packaged app ignores the hook: a fresh refusal (the pin is now another certificate's) goes to the user
      T.keepPin('127.0.0.1', server.port, 'AA:BB:CC');
      assert.equal((await connect(wc, server)).status.code, 'PIN_CHANGED');
      packaged = true;
      messageAnswer = () => ({ response: 1 });
      assert.deepEqual(await ask('tak:confirm-pin', wc, { host: '127.0.0.1', port: server.port }), { canceled: true });
      assert.equal(dialogCalls.filter(c => c.kind === 'message').length, 1, 'a packaged app asks the user');
    } finally { delete process.env.GENGIS_TAK_TEST_PIN; packaged = false; }
  } finally { await server.close(); }
});

/* ---------- the stream ---------- */
function fakeLink() {
  const got = [];
  return Object.assign(T.framing(), {
    got, token: 1, sender: { isDestroyed: () => false, send: (...a) => got.push(a) },
    pending: [], bytes: 0, dropped: 0, flushTimer: null
  });
}
const evTxt = (uid, extra) => '<event version="2.0" uid="' + uid + '" type="a-f-G"><point lat="1" lon="2"/><detail>' + (extra || '') + '</detail></event>';
const chunksOf = (text, size) => {
  const out = [];
  for (let at = 0; at < text.length; at += size) out.push(text.slice(at, at + size));
  return out;
};
function framed(link, chunks) {
  chunks.forEach(c => T.frame(link, Buffer.isBuffer(c) ? c : Buffer.from(c)));
  const out = link.pending.map(b => b.toString('utf8'));
  link.pending = []; link.bytes = 0;
  clearTimeout(link.flushTimer); link.flushTimer = null;
  return out;
}

test('the stream is framed on bytes: split, glued, nested, with declarations and rubbish between', () => {
  const link = fakeLink();
  // one event in three pieces, the second cut inside the closing tag
  const one = evTxt('a');
  assert.deepEqual(framed(link, [one.slice(0, 10), one.slice(10, one.length - 4), one.slice(one.length - 4)]), [one]);
  // two glued together, with a declaration and whitespace between them
  assert.deepEqual(framed(link, ['<?xml version="1.0"?>\n' + evTxt('b') + '\n  ' + evTxt('c')]), [evTxt('b'), evTxt('c')]);
  // a multi-byte character split across two reads
  const wide = Buffer.from(evTxt('d', '<remarks>caf\u00e9 \u2708\ufe0f</remarks>'), 'utf8');
  const cutAt = wide.indexOf(0xe2); // inside the aeroplane
  assert.deepEqual(framed(link, [wide.subarray(0, cutAt + 1), wide.subarray(cutAt + 1)]).map(s => s), [wide.toString('utf8')]);
  // a nested event (telestration) does not end the outer one
  const nested = '<event version="2.0" uid="outer" type="u-d-f-m"><point lat="1" lon="2"/><detail><event uid="inner" type="u-d-f"><point lat="3" lon="4"/></event></detail></event>';
  assert.deepEqual(framed(link, [nested]), [nested]);
  // text that only looks like a tag, and bytes before the first event
  assert.deepEqual(framed(link, ['rubbish <eventual/> more ', evTxt('e')]), [evTxt('e')]);
  // '<event' arriving alone at the end of a read is not a tag yet
  assert.deepEqual(framed(link, ['<event']), []);
  assert.deepEqual(framed(link, [' uid="f" type="a-f-G"><point lat="1" lon="2"/></event>']), ['<event uid="f" type="a-f-G"><point lat="1" lon="2"/></event>']);
  // a tag that only starts like one: <events> and <eventually> are text, and do not open anything
  assert.deepEqual(framed(link, ['<events><eventually/>' + evTxt('g') + '</events>']), [evTxt('g')]);
  assert.equal(link.depth, 0);
  assert.equal(link.dropped, 0);
});

test('an <event tag ending exactly at a read\'s boundary is counted once, and the stream keeps up', () => {
  // (the whole event, cut at every byte: the one that cuts inside '<event' is the one that used to count twice)
  const two = evTxt('boundary') + evTxt('after');
  for (let at = 1; at < two.length; at++) {
    const link = fakeLink();
    assert.deepEqual(framed(link, [two.slice(0, at), two.slice(at)]), [evTxt('boundary'), evTxt('after')], 'cut at ' + at);
    assert.equal(link.dropped, 0, 'cut at ' + at);
    assert.equal(link.depth, 0, 'cut at ' + at);
  }
  // and cut at every byte of an event with multi-byte characters, which must come back byte for byte
  const wide = Buffer.from(evTxt('wide', '<remarks>caf\u00e9 \u2708\ufe0f \ud83d\ude80 \u4e2d\u6587</remarks>'), 'utf8');
  for (let at = 1; at < wide.length; at++) {
    const link = fakeLink();
    const out = framed(link, [wide.subarray(0, at), wide.subarray(at)]);
    assert.equal(out.length, 1, 'cut at ' + at);
    assert.equal(out[0], wide.toString('utf8'), 'cut at ' + at);
  }
  // a long run in small reads: nothing is lost and the framer does not fall out of step
  const link = fakeLink();
  const run = Buffer.from(Array.from({ length: 500 }, (v, i) => evTxt('run-' + i)).join(''));
  const out = [];
  for (let at = 0; at < run.length; at += 7) out.push(...framed(link, [run.subarray(at, at + 7)]));
  assert.equal(out.length, 500);
  assert.equal(out[499], evTxt('run-499'));
  assert.equal(link.dropped, 0);
});

// Things a stream can hold that a search for '</event>' gets wrong. For each: what the reader should hand over,
// and then a good event, which must arrive whatever came before it.
const GOOD = evTxt('good');
const ODD = [
  ['an event that closes itself', '<event uid="solo" type="a-f-G"/>', ['<event uid="solo" type="a-f-G"/>']],
  ['one with a space before the slash', '<event uid="solo2" type="a-f-G" />', ['<event uid="solo2" type="a-f-G" />']],
  ['a self-closing event inside another', '<event uid="o" type="u-d-f-m"><detail><event uid="i" type="a-f-G"/></detail></event>',
    ['<event uid="o" type="u-d-f-m"><detail><event uid="i" type="a-f-G"/></detail></event>']],
  ['"<event" inside a comment', '<event uid="c1" type="a-f-G"><detail><!-- <event uid="ghost"> and </event> --></detail></event>',
    ['<event uid="c1" type="a-f-G"><detail><!-- <event uid="ghost"> and </event> --></detail></event>']],
  ['a comment between events', '<!-- <event uid="ghost"></event> -->' + GOOD, [GOOD]],
  ['"</event>" inside CDATA', '<event uid="c2" type="a-f-G"><detail><remarks><![CDATA[</event> <event uid="ghost">]]></remarks></detail></event>',
    ['<event uid="c2" type="a-f-G"><detail><remarks><![CDATA[</event> <event uid="ghost">]]></remarks></detail></event>']],
  ['a close tag with a space in it', '<event uid="sp" type="a-f-G"><detail/></event >', ['<event uid="sp" type="a-f-G"><detail/></event >']],
  ['"</event" in an attribute value', '<event uid="a&lt;/event&gt;" type="a-f-G" note="</event>"><detail/></event>',
    ['<event uid="a&lt;/event&gt;" type="a-f-G" note="</event>"><detail/></event>']],
  ['a declaration inside an unfinished event', '<event uid="cut" type="a-f-G"><detail><?xml version="1.0"?>' + GOOD, [GOOD]],
  ['a stray close tag', '</event>' + GOOD, [GOOD]],
  ['a doctype', '<!DOCTYPE event [<!ENTITY x "y">]>' + GOOD, [GOOD]],
  ['an element that starts like one', '<events><eventually/></events>' + GOOD, [GOOD]]
];

test('a stream that is not a tidy row of events: none of it silences the link', () => {
  ODD.forEach(([what, text, expected]) => {
    // in one read
    let link = fakeLink();
    assert.deepEqual(framed(link, [text]), expected, what);
    assert.deepEqual(framed(link, [GOOD]), [GOOD], what + ': the next event still arrives');
    assert.equal(link.depth, 0, what + ': nothing is left open');
    // and cut at every byte
    for (let at = 1; at < text.length; at++) {
      link = fakeLink();
      const out = framed(link, [text.slice(0, at), text.slice(at)]);
      assert.deepEqual(out, expected, what + ', cut at ' + at);
      assert.deepEqual(framed(link, [GOOD]), [GOOD], what + ', cut at ' + at + ': the next event still arrives');
    }
  });
});

test('tag names that are nearly "event", and tags that are nonsense, end where they should', () => {
  // The '>' that ends such a tag must end it for the reader too: if it does not, everything after is swallowed.
  // (none of these is an event tag: '<event>' opens one and '</event>' closes one, which is tried elsewhere)
  const odd = ['<e>', '<ev>', '<even>', '</e>', '</ev>', '</even>', '<>', '</>', '<!x>', '<eventx>', '</eventx>', '</event>'];
  odd.forEach(tag => {
    const link = fakeLink();
    assert.deepEqual(framed(link, [tag + GOOD]), [GOOD], tag + ' before an event');
    if (tag !== '</event>') {
      const link2 = fakeLink();
      assert.deepEqual(framed(link2, ['<event uid="w" type="a-f-G"><detail>' + tag + '</detail></event>']),
        ['<event uid="w" type="a-f-G"><detail>' + tag + '</detail></event>'], tag + ' inside an event');
    }
    // and byte by byte
    const text = tag + GOOD;
    for (let at = 1; at < text.length; at++) {
      const l = fakeLink();
      assert.deepEqual(framed(l, [text.slice(0, at), text.slice(at)]), [GOOD], tag + ' cut at ' + at);
    }
  });
});

// A reference that is allowed to be slow and simple: it works on the whole text at once, with no state to carry
// between reads, and is what the reader has to agree with for any way of cutting the stream up.
function reference(text) {
  const out = [];
  let at = 0, depth = 0, start = -1;
  while (at < text.length) {
    if (text.startsWith('<!--', at)) { const e = text.indexOf('-->', at); at = e < 0 ? text.length : e + 3; continue; }
    if (text.startsWith('<![CDATA[', at)) { const e = text.indexOf(']]>', at); at = e < 0 ? text.length : e + 3; continue; }
    if (text[at] !== '<') { at++; continue; }
    // the tag, to its '>', with quotes respected
    let i = at + 1, quote = '';
    while (i < text.length) {
      const c = text[i++];
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === '\'') { quote = c; continue; }
      if (c === '>') break;
      if (c === '<') { i--; break; }
    }
    if (i >= text.length && text[i - 1] !== '>') break;
    const tag = text.slice(at, i);
    if (/^<event[\s/>]/.test(tag)) {
      if (/\/>$/.test(tag)) { if (!depth) out.push(tag); }
      else { if (!depth) start = at; depth++; }
    } else if (/^<\/event\s*>$/.test(tag)) {
      if (depth && !--depth && start >= 0) { out.push(text.slice(start, i)); start = -1; }
    }
    at = i;
  }
  return out;
}

test('a stream put together at random is read as a plain reading of the whole text would read it', () => {
  // (a fixed seed, so a failure can be looked at again)
  let seed = 20261230;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = list => list[rnd(list.length)];
  const names = ['e', 'ev', 'even', 'event', 'eventx', 'detail', 'contact', 'remarks', 'link', '__group'];
  const values = ['plain', 'with "quotes"', 'a < b', '</event>', 'caf\u00e9 \u2708', '', 'a\'b'];
  function randomEvent(depth) {
    const uid = 'u' + rnd(1000);
    const bits = [];
    for (let i = 0, n = rnd(4); i < n; i++) {
      const what = rnd(10);
      if (what === 0) bits.push('<!-- ' + pick(values) + ' <event uid="ghost"> -->');
      else if (what === 1) bits.push('<![CDATA[' + pick(values) + ']]>');
      else if (what === 2 && depth < 2) bits.push(randomEvent(depth + 1));
      else {
        const name = pick(names);
        const attr = rnd(2) ? ' k="' + pick(values).replace(/[<&"]/g, '') + '"' : '';
        bits.push(rnd(2) ? '<' + name + attr + '/>' : '<' + name + attr + '>' + pick(values).replace(/[<&]/g, '') + '</' + name + '>');
      }
    }
    const inner = bits.join('');
    if (!inner && rnd(3) === 0) return '<event uid="' + uid + '" type="a-f-G"' + (rnd(2) ? ' ' : '') + '/>';
    return '<event uid="' + uid + '" type="a-f-G"><point lat="1" lon="2"/><detail>' + inner + '</detail></event' + (rnd(4) === 0 ? ' ' : '') + '>';
  }
  for (let round = 0; round < 60; round++) {
    const parts = [];
    for (let i = 0, n = 1 + rnd(4); i < n; i++) {
      parts.push(randomEvent(0));
      if (rnd(3) === 0) parts.push(pick(['\n', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', '  ', '<!-- between -->', '</event>', '<e>']));
    }
    const text = parts.join('');
    const want = reference(text);
    // read in pieces of a random size, and byte by byte
    for (const size of [text.length, 1 + rnd(7), 3, 1]) {
      const link = fakeLink();
      const got = [];
      for (let at = 0; at < text.length; at += size) got.push(...framed(link, [text.slice(at, at + size)]));
      assert.deepEqual(got, want, 'round ' + round + ', pieces of ' + size + ': ' + JSON.stringify(text));
      assert.equal(link.dropped, 0, 'round ' + round + ', pieces of ' + size);
    }
  }
});

test('what never ends is bounded too, and the reader finds its place again', () => {
  const big = n => 'x'.repeat(n);
  const cases = [
    ['a comment that never ends', '<event uid="x" type="a-f-G"><detail><!-- ' + big(300 * 1024)],
    ['a CDATA section that never ends', '<event uid="x" type="a-f-G"><detail><![CDATA[' + big(300 * 1024)],
    ['a quote that is never closed', '<event uid="x" type="a-f-G" note="' + big(300 * 1024)],
    ['a tag that never ends', '<event uid="x" type="a-f-G"><detail attr' + big(300 * 1024)],
    ['an event that never ends', '<event uid="x" type="a-f-G"><detail>' + big(300 * 1024)]
  ];
  cases.forEach(([what, text]) => {
    const link = fakeLink();
    // nothing comes out of it, it is counted once, and the reader holds no more than the cap allows
    assert.deepEqual(framed(link, chunksOf(text, 65536)), [], what);
    assert.equal(link.dropped, 1, what);
    assert.ok(link.len <= 65536, what + ': memory is bounded (' + link.len + ')');
    // after it, the reader waits for a point it can trust: a declaration, or an event with a uid
    assert.deepEqual(framed(link, ['<event uid="ignored-until-resync"']), [], what);
    assert.deepEqual(framed(link, ['<?xml version="1.0"?>' + GOOD]), [GOOD], what + ': a declaration brings it back');
    const other = fakeLink();
    framed(other, chunksOf(text, 65536));
    assert.deepEqual(framed(other, ['</detail></event>' + GOOD]), [GOOD], what + ': an event with a uid brings it back');
  });
});

test('a section that holds the start of another one, inside an event and between events', () => {
  // The bytes that opened a comment or a CDATA section may themselves be part of what is dropped, so once the
  // reader is looking for a point to trust it enters neither; and a section between events is bounded by its own
  // length, because its bytes are thrown away as they are read.
  const y = 'y'.repeat(300 * 1024);
  const cases = [
    ['CDATA holding a comment start, in an event over the cap', '<event uid="x" type="a-f-G"><detail><remarks><![CDATA[' + y + ' <!-- ]]></remarks></detail></event>', 1],
    ['a comment holding a CDATA start, in an event over the cap', '<event uid="x" type="a-f-G"><detail><!-- ' + y + ' <![CDATA[ --></detail></event>', 1],
    ['CDATA between events that never ends', '<![CDATA[' + y, 1],
    ['a comment between events that never ends', '<!-- ' + y, 1],
    ['a comment between events full of event tags', '<!-- ' + '<event uid="ghost">'.repeat(2000) + ' -->', 0]
  ];
  cases.forEach(([what, text, dropped]) => {
    [65536, 7].forEach(size => {
      const link = fakeLink();
      assert.deepEqual(framed(link, chunksOf(text, size)), [], what + ' [' + size + ']');
      assert.equal(link.dropped, dropped, what + ' [' + size + ']: counted');
      assert.ok(link.len < 65536 + 16, what + ': memory is bounded (' + link.len + ')');
      assert.deepEqual(framed(link, chunksOf('<?xml version="1.0"?>' + GOOD, size)), [GOOD], what + ' [' + size + ']: it hears again');
    });
  });
});

test('whatever rubbish comes first, events arrive again within a bounded number of bytes', () => {
  let seed = 7773;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pieces = ['<', '>', '/', '"', '\'', '<!--', '-->', '<![CDATA[', ']]>', '<?xml ', '<?', '?>', '<event ', '<event',
    'uid="x"', 'type="a-f-G"', '/>', '</event>', '</event', '<!DOCTYPE x [', ']>', '\u00e9\u2708', 'abc', '\n', ' ', '<e>', '<events>'];
  let needed = 0;
  for (let round = 0; round < 120; round++) {
    const bits = [];
    for (let i = 0, n = 1 + rnd(40); i < n; i++) bits.push(pieces[rnd(pieces.length)]);
    const rubbish = bits.join('');
    const link = fakeLink();
    const size = 1 + rnd(9);
    framed(link, chunksOf(rubbish, size));
    // a declared event right away, if the rubbish left the reader anywhere it can hear it
    let out = framed(link, chunksOf('<?xml version="1.0" standalone="yes"?>' + GOOD, size));
    if (!out.length) {
      // otherwise: the reader is inside something the rubbish opened, which is bounded by the cap
      needed++;
      framed(link, chunksOf('y'.repeat(T.LIMITS.MAX_EVENT + 1), 65536));
      out = framed(link, chunksOf('<?xml version="1.0" standalone="yes"?>' + GOOD, size));
    }
    assert.deepEqual(out, [GOOD], 'round ' + round + ' (pieces of ' + size + '): ' + JSON.stringify(rubbish));
    assert.ok(link.len < 65536 + 16, 'round ' + round + ': memory is bounded');
  }
  assert.ok(needed < 120, 'most rubbish does not even cost that: ' + needed + ' of 120 rounds did');
});

test('a read of any size is taken in pieces, so the caps hold whatever the socket hands over at once', () => {
  // One read of 4 MB: nothing of it is an event, and the reader must not hold it all to find that out.
  const link = fakeLink();
  assert.deepEqual(framed(link, [Buffer.alloc(4 << 20, 0x79)]), []);
  assert.ok(link.len < 65536 + 16, 'it kept no more than a read: ' + link.len);
  // the same with an event over the cap in it, then a good one: one drop, and the good one arrives
  const link2 = fakeLink();
  const big = '<event uid="big" type="a-f-G"><detail><remarks>' + 'y'.repeat(2 << 20) + '</remarks></detail></event>';
  assert.deepEqual(framed(link2, [Buffer.from(big + GOOD)]), [GOOD]);
  assert.equal(link2.dropped, 1);
  assert.ok(link2.len < 65536 + 16, 'and it gave the room back: ' + link2.len);
});

test('an event that is too large is dropped and counted, and the next one still arrives', () => {
  // just over the cap, and well over it, in one read and in many: the size that used to slip past was the one
  // that still fitted the reader's buffer
  const sizes = [T.LIMITS.MAX_EVENT + 1, T.LIMITS.MAX_EVENT + 8192, 272 * 1024, 300 * 1024];
  sizes.forEach(size => {
    const head = '<event uid="big" type="a-f-G"><detail><remarks>', tail = '</remarks></detail></event>';
    const big = head + 'x'.repeat(size - head.length - tail.length) + tail;
    assert.equal(big.length, size);
    [[big], [big.slice(0, 1000), big.slice(1000)], chunksOf(big, 65536)].forEach((reads, kind) => {
      const link = fakeLink();
      const out = framed(link, reads.concat([evTxt('after')]));
      assert.deepEqual(out, [evTxt('after')], size + ' bytes, reads ' + kind);
      assert.equal(link.dropped, 1, size + ' bytes, reads ' + kind);
      assert.ok(link.len < 64, 'nothing of it is kept');
    });
  });
  // the largest event that is still taken
  const link = fakeLink();
  const head = '<event uid="full" type="a-f-G"><detail><remarks>', tail = '</remarks></detail></event>';
  const full = head + 'x'.repeat(T.LIMITS.MAX_EVENT - head.length - tail.length) + tail;
  assert.equal(framed(link, chunksOf(full, 65536)).length, 1);
  assert.equal(link.dropped, 0);
});

test('a flood keeps to the caps: the oldest are dropped and counted, nothing is lost silently', () => {
  const link = fakeLink();
  const many = [];
  for (let i = 0; i < 100000; i++) many.push(evTxt('flood-' + i));
  const text = Buffer.from(many.join(''));
  for (let at = 0; at < text.length; at += 65536) {
    T.frame(link, text.subarray(at, at + 65536));
    assert.ok(link.pending.length <= T.LIMITS.MAX_PENDING_EVENTS, 'events held: ' + link.pending.length);
    assert.ok(link.bytes <= T.LIMITS.MAX_PENDING_BYTES + 65536, 'bytes held: ' + link.bytes);
    assert.ok(link.len < 4096, 'the reader keeps no backlog of its own: ' + link.len);
    assert.ok(link.depth <= 1, 'it stays in step with the stream');
  }
  clearTimeout(link.flushTimer);
  assert.equal(link.pending.length + link.dropped, 100000, 'nothing is lost without being counted');
  assert.equal(link.pending.length, T.LIMITS.MAX_PENDING_EVENTS, 'the newest fill the queue');
  assert.match(link.pending[link.pending.length - 1].toString(), /uid="flood-99999"/);
});

test('events reach the page in batches, with the number dropped', async () => {
  freshStore('batch');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const up = await connect(wc, server);
    assert.equal(up.status.state, 'open');
    server.push('<?xml version="1.0"?>' + evTxt('one') + evTxt('two'));
    const batch = await until(() => wc.events[0], 'a batch of events');
    assert.equal(batch[0], 'tak:events');
    assert.equal(batch[1], up.token);
    assert.deepEqual(batch[2], [evTxt('one'), evTxt('two')]);
    assert.equal(batch[3], 0);
    await ask('tak:disconnect', wc, up.token);
    assert.ok(!wc.sent.some(s => s[0] === 'tak:status' && s[1] === up.token && s[2].state === 'closed'), 'the page asked for it: no status');
  } finally { await server.close(); }
});

/* ---------- what the page sends ---------- */
test('a flood over the socket: everything arrives or is counted, and the link still answers', async () => {
  freshStore('backpressure');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const up = await connect(wc, server);
    assert.equal(up.status.state, 'open');
    T.set({ pingMs: 60 });
    assert.deepEqual(await ask('tak:ping', wc, { token: up.token, on: true }), { ok: true });
    // 40 MB of events as fast as the socket takes them
    const count = 40000;
    let text = '';
    for (let i = 0; i < count; i++) {
      text += '<event version="2.0" uid="flood-' + i + '" type="a-f-G"><point lat="1" lon="2"/><detail><remarks>'
        + 'x'.repeat(900) + '</remarks></detail></event>';
      if (text.length > 1 << 20) { server.push(text); text = ''; }
    }
    if (text) server.push(text);
    // everything the server sent is either handed to the page or counted as dropped
    await until(() => {
      const got = wc.events.reduce((n, e) => n + e[2].length + e[3], 0);
      return got >= count ? got : 0;
    }, 'all ' + count + ' events to be accounted for');
    const delivered = wc.events.reduce((n, e) => n + e[2].length, 0);
    const dropped = wc.events.reduce((n, e) => n + e[3], 0);
    assert.equal(delivered + dropped, count, 'nothing is lost without being counted');
    assert.ok(wc.events.length > 1, 'it came in batches: ' + wc.events.length);
    assert.ok(wc.events.every(e => e[1] === up.token), 'every batch carries the token');
    // reading is going again, the ping still goes out, and the link closes when asked
    const link = T.links.get(wc.id);
    await until(() => link.paused === false, 'reading to start again');
    assert.equal(link.paused, false, 'reading is going again');
    assert.ok(link.pauses > 0, 'and it did stop reading while the page was behind');
    const pings = server.received.length;
    await until(() => server.received.length > pings, 'a ping while all that was going on');
    assert.match(server.received[server.received.length - 1], /type="t-x-c-t"/);
    T.set({ pingMs: 0 });
    await ask('tak:disconnect', wc, up.token);
    assert.equal(T.links.get(wc.id), undefined);
  } finally { await server.close(); }
});

test('one event per send, written here: markup in a value cannot become markup', async () => {
  freshStore('send');
  let at = 1000; // a clock of its own for the rate limits, so the bucket can be counted exactly
  T.set({ tick: () => at });
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const up = await connect(wc, server);
    const nasty = '</event><event uid="smuggled" type="a-h-G">';
    const r = await ask('tak:send', wc, {
      token: up.token,
      wire: {
        uid: 'GenGIS-1-2' + nasty, type: 'b-m-p-s-m', how: 'h-g-i-g-o', staleS: 60, lat: 48.8584, lon: 2.2945,
        hae: null, ce: 9.5, le: null,
        detail: [{ name: 'contact', attrs: { callsign: '<script>alert(1)</script>' }, kids: [], text: '' },
          { name: 'remarks', attrs: {}, kids: [], text: 'line & "quote" <b>bold</b>' + nasty },
          { name: 'archive', attrs: {}, kids: [], text: '' }]
      }
    });
    assert.deepEqual(r, { ok: true });
    const got = await until(() => server.received[0], 'the event at the server');
    assert.equal(server.received.length, 1, 'one event arrived, not two');
    assert.equal((got.match(/<event/g) || []).length, 1);
    assert.ok(got.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(got.includes('&lt;/event&gt;'), 'the smuggled end tag is text');
    assert.ok(!/uid="smuggled"/.test(got));
    assert.match(got, /<point lat="48\.8584000" lon="2\.2945000" hae="9999999\.0" ce="9\.5" le="9999999\.0"\/>/);
    assert.match(got, /time="\d{4}-\d\d-\d\dT[\d:.]+Z" start="/, 'the times are this process\'s own');
    const stale = Date.parse(/stale="([^"]+)"/.exec(got)[1]) - Date.parse(/time="([^"]+)"/.exec(got)[1]);
    assert.equal(stale, 60000);

    // the types that are not ours, and values that make no sense
    const bad = (wire, why) => ask('tak:send', wc, { token: up.token, wire: Object.assign({ uid: 'u', type: 'b-m-p-s-m', staleS: 60, lat: 1, lon: 2, detail: [] }, wire) }).then(x => assert.deepEqual(x, { error: 'bad_event' }, why));
    await bad({ type: 't-x-takp-q' }, 'protocol negotiation');
    await bad({ type: 'b-t-f' }, 'chat');
    await bad({ type: '<script>' }, 'markup as a type');
    await bad({ uid: 'x'.repeat(129) }, 'a long uid');
    await bad({ uid: '\u0001\u0002' }, 'a uid of nothing but characters XML cannot carry');
    await bad({ lat: 91 }, 'off the planet');
    await bad({ lon: NaN }, 'not a number');
    await bad({ staleS: 1 }, 'too soon');
    await bad({ staleS: 60.5 }, 'not whole');
    assert.deepEqual(await ask('tak:send', wc, { token: up.token, wire: null }), { error: 'bad_event' });
    assert.deepEqual(await ask('tak:send', wc, { token: up.token + 99, wire: { uid: 'u', type: 'b-m-p-s-m', staleS: 60, lat: 1, lon: 2, detail: [] } }), { error: 'closed' });
    // one event, too large
    const huge = { uid: 'u', type: 'b-m-p-s-m', staleS: 60, lat: 1, lon: 2, detail: [] };
    for (let i = 0; i < 40; i++) huge.detail.push({ name: 'remarks', attrs: {}, kids: [], text: 'y'.repeat(4096) });
    assert.deepEqual(await ask('tak:send', wc, { token: up.token, wire: huge }), { error: 'too_large' });
    assert.equal(server.received.length, 1, 'none of those reached the server');

    // The rate limit: the burst is exactly what the bucket holds. The wall clock is put back an hour at the same
    // time, which must hand out nothing extra.
    T.set({ now: () => Date.now() - 3600e3 });
    const burst = async (n, uid, type) => {
      let sent = 0, rated = 0, other = 0;
      for (let i = 0; i < n; i++) {
        const one = await call('tak:send', wc, { token: up.token, wire: { uid: uid + i, type: type || 'b-m-p-s-m', staleS: 60, lat: 1, lon: 2, detail: [] } });
        if (one.ok) sent++; else if (one.error === 'rate') rated++; else other++;
      }
      return { sent, rated, other };
    };
    at += 60000; // (long enough for the bucket to be full again after everything tried above)
    assert.deepEqual(await burst(100, 'burst-'), { sent: T.LIMITS.BURST, rated: 100 - T.LIMITS.BURST, other: 0 }, 'the burst the bucket holds');
    at += 1000; // a second of waiting is worth exactly the rate
    assert.deepEqual(await burst(30, 'later-'), { sent: T.LIMITS.RATE, rated: 30 - T.LIMITS.RATE, other: 0 });
    at += 1000; // an event the page should not have sent costs a place in the bucket just the same
    assert.deepEqual(await burst(20, 'nonsense-', 'b-t-f'), { sent: 0, rated: 0, other: 20 });
    assert.deepEqual(await burst(5, 'after-nonsense-'), { sent: 0, rated: 5, other: 0 }, 'nonsense is paid for too');
    T.set({ tick: null, now: () => Date.now() });
    await ask('tak:disconnect', wc, up.token);
    assert.deepEqual(await ask('tak:send', wc, { token: up.token, wire: { uid: 'u', type: 'b-m-p-s-m', staleS: 60, lat: 1, lon: 2, detail: [] } }), { error: 'closed' });
  } finally { await server.close(); }
});

test('what the page asks to send is sent whole, or refused: nothing is quietly left out', () => {
  const at = Date.UTC(2026, 11, 30, 12, 0, 0);
  const wire = extra => Object.assign({ uid: 'u', type: 'a-f-G-U-C', staleS: 60, lat: 1, lon: 2, detail: [] }, extra);
  const node = (name, attrs, kids, text) => ({ name, attrs: attrs || {}, kids: kids || [], text: text || '' });
  const refused = (extra, why) => assert.deepEqual(T.eventXml(wire(extra), at), { error: 'bad_event' }, why);

  // what goes through
  const one = T.eventXml(wire({ detail: [
    node('contact', { callsign: 'Pat' }),
    node('track', { course: 90, speed: 3.5 }),
    node('__group', { name: 'Cyan', role: 'Team Member' }),
    node('remarks', {}, [], 'a line of remarks'),
    node('link', { uid: 'x' }, [node('point', { lat: 1 })])
  ] }), at);
  assert.ok(one.xml.includes('<contact callsign="Pat"/>'));
  assert.ok(one.xml.includes('<track course="90" speed="3.5"/>'), 'a number is written as a number');
  assert.ok(one.xml.includes('<remarks>a line of remarks</remarks>'));
  assert.ok(one.xml.includes('<link uid="x"><point lat="1"/></link>'));
  assert.ok(one.xml.includes('time="2026-12-30T12:00:00.000Z"'));
  // a value the page has not got is written as an empty one, as the Android side writes it
  assert.ok(T.eventXml(wire({ detail: [node('contact', { callsign: 'Pat', team: null, role: undefined })] }), at).xml
    .includes('<contact callsign="Pat" team="" role=""/>'));

  // what is refused
  refused({ detail: [node('event', { uid: 'ghost' })] }, 'an event inside an event');
  refused({ detail: [node('EVENT')] }, 'in any letter case');
  refused({ detail: [node('detail', { xmlns: 'http://example' })] }, 'a namespace');
  refused({ detail: [node('detail', { 'XMLNS:x': 'http://example' })] }, 'a namespace in any case');
  refused({ detail: [node('<script>')] }, 'a name that is not a name');
  refused({ detail: [node('contact', { 'bad key': 'x' })] }, 'an attribute key that is not a name');
  refused({ detail: [node('x'.repeat(65))] }, 'a name too long');
  refused({ detail: [node('contact', { callsign: 'y'.repeat(4097) })] }, 'a value over 4096');
  refused({ detail: [node('remarks', {}, [], 'y'.repeat(4097))] }, 'a text over 4096');
  refused({ detail: 'not a list' }, 'a detail that is not a list');
  refused({ detail: ['text'] }, 'a detail of things that are not nodes');
  refused({ detail: [null] }, 'a detail holding nothing');
  refused({ uid: 'x'.repeat(129) }, 'a long uid');
  refused({ uid: '' }, 'no uid');
  refused({ type: 't-x-takp-q' }, 'protocol negotiation');
  refused({ type: 'b-t-f' }, 'chat');
  refused({ how: 'Harry' }, 'a how that is not one');
  refused({ how: 'h-' }, 'a how that stops short');
  refused({ staleS: 4 }, 'too soon');
  refused({ staleS: 60.5 }, 'not whole');
  refused({ lat: 91 }, 'off the planet');
  refused({ lon: NaN }, 'not a number');
  // an ordinary name that starts like a namespace is fine, and so is no how at all
  assert.ok(T.eventXml(wire({ detail: [node('detail', { 'xmlns-ok': 'yes' })] }), at).xml.includes('<detail xmlns-ok="yes"/>'));
  assert.ok(T.eventXml(wire({ how: undefined }), at).xml.includes('how="h-g-i-g-o"'));
  assert.ok(T.eventXml(wire({ how: 'm-g' }), at).xml.includes('how="m-g"'));

  // depth: a child of <detail> is the first level, and the ninth is one too many
  const nest = depth => { // a chain `depth` deep
    const top = node('n0');
    let tip = top;
    for (let i = 1; i < depth; i++) { const kid = node('n' + i); tip.kids.push(kid); tip = kid; }
    return top;
  };
  assert.ok(T.eventXml(wire({ detail: [nest(8)] }), at).xml.includes('<n7/>'), 'eight deep is written');
  refused({ detail: [nest(9)] }, 'nine deep');
  // the number of nodes in the whole detail, not per node
  const many = n => Array.from({ length: n }, (v, i) => node('n' + i));
  assert.ok(T.eventXml(wire({ detail: many(3000) }), at).xml.includes('<n2999/>'), 'three thousand is written');
  refused({ detail: many(3001) }, 'one node too many');
  assert.deepEqual(T.eventXml(wire({ detail: [node('a', {}, many(3000))] }), at), { error: 'bad_event' }, 'children count too');
  // there is no limit on how many attributes one node may carry
  const wide = {};
  for (let i = 0; i < 200; i++) wide['a' + i] = i;
  assert.ok(T.eventXml(wire({ detail: [node('contact', wide)] }), at).xml.includes('a199="199"'));

  // a text or a value loses what XML cannot carry; a uid is taken as it stands or not at all, because another
  // uid is another object
  assert.ok(T.eventXml(wire({ detail: [node('remarks', {}, [], 'a\u0007b\u0000c')] }), at).xml.includes('<remarks>abc</remarks>'));
  refused({ uid: '\ud800' }, 'a uid of a lone surrogate');
  refused({ uid: '\u0001\u0002' }, 'a uid of nothing but characters XML cannot carry');
  refused({ uid: 'keep\ud800me' }, 'a uid with a lone surrogate in it');
  refused({ uid: 'keep\u0007me' }, 'a uid with a control character in it');
  refused({ uid: 'keep\uffffme' }, 'a uid with a character XML forbids');
  assert.ok(T.eventXml(wire({ uid: 'GenGIS-7-9 caf\u00e9 \ud83d\ude80' }), at).xml.includes('uid="GenGIS-7-9 caf\u00e9 \ud83d\ude80"'), 'a uid that is fine goes as it is');
  // the white space of a value survives the trip: a reader would turn the characters themselves into spaces
  assert.ok(T.eventXml(wire({ detail: [node('contact', { callsign: 'a\tb\nc\rd' })] }), at).xml
    .includes('callsign="a&#9;b&#10;c&#13;d"'));

  // a height or an error that is missing or past what CoT can say is unknown, and that is not a refusal
  assert.ok(T.eventXml(wire({ hae: 1e300, ce: -5, le: null }), at).xml.includes('hae="9999999.0" ce="9999999.0" le="9999999.0"'), 'an error below none is no error');
  assert.ok(T.eventXml(wire({ hae: -1e300, ce: 2, le: 3 }), at).xml.includes('hae="9999999.0" ce="2.0" le="3.0"'));
  assert.ok(T.eventXml(wire({ hae: -120.5, ce: 9.5, le: NaN }), at).xml.includes('hae="-120.5" ce="9.5" le="9999999.0"'), 'below sea level is a height');

  // an event that would be too large to send says so, and is not built out first
  const flood = Array.from({ length: 2000 }, () => node('remarks', {}, [], 'z'.repeat(4096)));
  const started = Date.now();
  assert.deepEqual(T.eventXml(wire({ detail: flood }), at), { error: 'too_large' });
  assert.ok(Date.now() - started < 1000, 'it stops as soon as it is past the cap');
});

test('the keepalive ping is off until it is switched on, and carries no position', async () => {
  freshStore('ping');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const up = await connect(wc, server);
    assert.deepEqual(await ask('tak:ping', wc, { token: up.token, on: false }), { ok: true });
    await sleep(150);
    assert.equal(server.received.length, 0, 'nothing is sent on its own');
    // switched on, with its interval shortened for the test: the server gets one, and only then
    T.set({ pingMs: 120 });
    assert.deepEqual(await ask('tak:ping', wc, { token: up.token, on: true }), { ok: true });
    const link = T.links.get(wc.id);
    assert.ok(link.pingTimer, 'a timer is running');
    assert.match(link.pingUid, /^[0-9a-f]{16}-ping$/);
    assert.equal(server.received.length, 0, 'the first one is an interval later, not at once');
    const beat = await until(() => server.received[0], 'a ping at the server');
    assert.match(beat, /type="t-x-c-t"/);
    assert.match(beat, /<point lat="0\.0000000" lon="0\.0000000" hae="9999999\.0" ce="9999999\.0" le="9999999\.0"\/>/);
    assert.ok(beat.includes(link.pingUid));
    assert.ok(!/<detail>[^<]/.test(beat), 'it says nothing else');
    // switched off again, nothing more is sent
    assert.deepEqual(await ask('tak:ping', wc, { token: up.token, on: false }), { ok: true });
    const was = server.received.length;
    await sleep(300);
    assert.equal(server.received.length, was);
    // the page may not send that type itself
    assert.deepEqual(await ask('tak:send', wc, { token: up.token, wire: { uid: 'u', type: 't-x-c-t', staleS: 60, lat: 0, lon: 0, detail: [] } }), { error: 'bad_event' });
    T.set({ pingMs: 0 });
    await ask('tak:disconnect', wc, up.token);
  } finally { await server.close(); }
});

test('a server that closes the connection says so, and a reconnect still asks about a changed certificate', async () => {
  freshStore('closed');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const up = await connect(wc, server);
    assert.equal(up.status.state, 'open');
    server.dropAll(); // the server ends it, with no error for the client to read
    const closed = await until(() => wc.sent.find(s => s[0] === 'tak:status' && s[1] === up.token && s[2].state === 'closed'), 'the close');
    assert.ok(['CLOSED', 'RESET'].includes(closed[2].code), 'got ' + closed[2].code);
    // This address's certificate was confirmed once: the pin is the one stored for it.
    T.keepPin('127.0.0.1', server.port, pki.server.fingerprint);
    const port = server.port;
    await server.close();
    // The administrator hands out a new package, with another CA. The pin is not dropped by importing it, so the
    // new server's certificate is something the user has to look at.
    const other = certs.pki({ san: ['127.0.0.1'] });
    const file = await packageFile(other, { connect: '127.0.0.1:' + port + ':ssl' });
    openAnswer = () => ({ canceled: false, filePaths: [file] });
    assert.equal((await ask('tak:import', wc)).ok, true);
    assert.equal(JSON.parse(onDisk()).pins['127.0.0.1:' + port], pki.server.fingerprint, 'importing a package drops no pin');
    const next = await faketak.start({ pki: other, port });
    try {
      const again = await connect(wc, next);
      assert.equal(again.status.code, 'PIN_CHANGED', 'the chain is good now, but the certificate is another');
      assert.equal(again.status.peer.fingerprint, other.server.fingerprint);
    } finally { await next.close(); }
  } finally { await server.close(); }
});

test('a certificate that may only be a client is not accepted as a server', async () => {
  freshStore('eku');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  // the same CA, the right name, but a certificate issued for a client
  const asServer = certs.issue({ cn: 'takserver', san: ['127.0.0.1'], ca: pki.root, eku: ['client'] });
  const server = await faketak.start({ pki: Object.assign({}, pki, { server: asServer }) });
  try {
    keep(pki);
    const r = await connect(wc, server);
    assert.notEqual(r.status.state, 'open', 'it must not open');
    assert.ok(['UNTRUSTED', 'FAILED', 'RESET', 'CLOSED'].includes(r.status.code), 'got ' + r.status.code);
  } finally { await server.close(); }
});

/* ---------- the life cycle ---------- */
test('a reload, a new connection and a closed window each end the link', async () => {
  freshStore('life');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const server = await faketak.start({ pki });
  try {
    keep(pki);
    const first = await connect(wc, server);
    assert.equal(first.status.state, 'open');
    // a second connect replaces the first, and says nothing about it
    const second = await connect(wc, server);
    assert.equal(second.status.state, 'open');
    assert.ok(!wc.sent.some(s => s[0] === 'tak:status' && s[1] === first.token && s[2].state === 'closed'));
    await until(() => server.sockets.size === 1, 'the old socket to go');
    // a reload (did-start-navigation on the main frame) closes it
    wc.listeners['did-start-navigation']({ isMainFrame: true, isSameDocument: false });
    assert.equal(T.links.get(wc.id), undefined);
    await until(() => server.sockets.size === 0, 'the socket to go');
    // the window closing does the same, and does not throw when there is nothing open
    wc.listeners.destroyed();
    // for one token, 'open' never comes after 'closed'
    const order = wc.sent.filter(s => s[0] === 'tak:status');
    const seen = new Map();
    order.forEach(([, token, st]) => {
      if (st.state === 'open') assert.notEqual(seen.get(token), 'closed', 'open after closed for ' + token);
      seen.set(token, st.state);
    });
  } finally { await server.close(); }
});

test('a server that is not there, and a port that does not speak TLS', async () => {
  freshStore('network');
  const wc = fakeWc();
  const pki = certs.pki({ san: ['127.0.0.1'] });
  keep(pki);
  const net = require('net');
  const plain = net.createServer(s => s.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
  await new Promise(res => plain.listen(0, '127.0.0.1', res));
  try {
    assert.equal((await connect(wc, { port: plain.address().port })).status.code, 'NOT_TLS', 'a port that answers in plain HTTP');
    const free = await new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
    assert.equal((await connect(wc, { port: free })).status.code, 'REFUSED');
  } finally { plain.close(); }
});

/* ---------- where the system cannot encrypt ---------- */
test('without the system\'s encryption the client is kept in memory only', async () => {
  freshStore('memory');
  const wc = fakeWc();
  encryption = false;
  const pki = certs.pki({ san: ['127.0.0.1'] });
  const file = await packageFile(pki);
  openAnswer = () => ({ canceled: false, filePaths: [file] });
  const r = await ask('tak:import', wc);
  assert.equal(r.ok, true);
  assert.equal(r.state.kept, false);
  assert.equal(r.state.client.subject, 'user1');
  assert.ok(!onDisk().includes('PRIVATE KEY'), 'no key on disk');
  assert.ok(!/"client"/.test(onDisk()), 'no client record at all');
  assert.ok(!onDisk().includes(pki.client.certPem.split('\n')[1]), 'not even the client certificate');
  assert.ok(onDisk().includes('"ca"'), 'the CA, which is public, is');
  assert.ok(T.credentials(), 'the link can still be made this session');
  const server = await faketak.start({ pki });
  try {
    const up = await connect(wc, server);
    assert.equal(up.status.state, 'open');
    await ask('tak:disconnect', wc, up.token);
  } finally { await server.close(); encryption = true; }
});

/* ---------- nothing secret anywhere ---------- */
test('nothing the page was ever told holds a password, a path, a key or a raw error', () => {
  // Every reply of the whole suite, and every event and status message sent to any of its pages, whatever order
  // the tests ran in.
  const text = JSON.stringify(replies) + JSON.stringify(allSent);
  const secrets = ['atakatak', 'other-one', 'BEGIN', 'PRIVATE KEY', TMP, TMP.replace(/\\/g, '/'), '.p12', 'config.pref',
    'ENOENT', 'ECONNREFUSED', 'ERR_SSL', 'self signed', 'certificate signature failure', 'mac verify'];
  secrets.forEach(secret => assert.ok(!text.includes(secret), 'the page was told ' + secret));
  // every close code that crossed is one of the fixed list
  const codes = allSent.filter(a => a[0] === 'tak:status' && a[2] && a[2].state === 'closed').map(a => a[2].code);
  const known = ['NO_CERT', 'CLIENT_CERT_EXPIRED', 'UNTRUSTED', 'SERVER_CERT_EXPIRED', 'NAME_MISMATCH', 'PIN_CHANGED',
    'CLIENT_REJECTED', 'NOT_TLS', 'REFUSED', 'NOT_FOUND', 'TIMEOUT', 'UNREACHABLE', 'RESET', 'BACKGROUND', 'CLOSED', 'FAILED'];
  codes.forEach(code => assert.ok(known.includes(code), 'a close code of its own: ' + code));
  assert.ok(replies.length > 60, 'the replies of the whole suite were looked at: ' + replies.length);
  assert.ok(codes.length > 10, 'and the statuses: ' + codes.length);
});
