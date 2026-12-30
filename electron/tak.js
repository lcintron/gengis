/* GenGIS desktop app - the live link to a TAK server's TLS input, port 8089 (js/tak.js). A web page cannot open a
 * TLS socket, and must never hold the client certificate, so everything to do with certificates happens here: the
 * files are picked in a dialog this process opens, read by electron/p12.js, and kept encrypted by the operating
 * system (safeStorage) in tak.json; where that is not available they stay in memory for the session. The page only
 * ever sees a summary (subject, issuer, expiry, SHA-256 fingerprint), never a path, a password, a key or a raw
 * error message.
 *
 * The client certificate is sent to the server during the handshake, which is before this side has judged the
 * server's own certificate: that is how TLS client certificates work, here as in ATAK and every other TAK client.
 * A server that asks for it therefore learns which certificate GenGIS holds even when the connection is then
 * refused. Nothing else is sent before the chain, the name or the pin have been accepted. TLS 1.2 is the floor;
 * 1.3 is used whenever the server has it, as Node negotiates by default.
 *
 * The chain is always checked against the user's own CA (never rejectUnauthorized: false). TAK Server's own
 * certificates carry the name makeCert.sh gave them ("takserver"), so a client connecting by address usually sees
 * a name mismatch: then the connection stops, the page says so, and the user confirms the server's fingerprint in
 * a dialog this process shows (confirmPin). The pin is checked beside the chain, never instead of it. Sessions are
 * never resumed: Electron's TLS skips checkServerIdentity on a resumed session, so the peer is verified again
 * after every handshake.
 *
 * One link per window; it closes on reload, navigation and window close, as electron/mavlink.js does. Nothing is
 * sent unless the page sends it (or the keepalive ping, while switched on), one event at a time, written here from
 * values this process validates, rate-limited. */
const { app, ipcMain, dialog, safeStorage, BrowserWindow } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');
const zlib = require('zlib');
const files = require('./files');
const p12 = require('./p12');

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const CONNECT_TIMEOUT = 15000;   // ms for the connection and the handshake together
const KEEPALIVE_MS = 30000;      // TCP keepalive (not a message: the ping below is one)
const MAX_EVENT = 262144;        // a received event larger than this is dropped and counted
const BATCH_MS = 100;            // events go to the page in batches
const MAX_PENDING_BYTES = 4 << 20, MAX_PENDING_EVENTS = 4000; // held for a page that is not keeping up
const MAX_SEND = 131072;         // a sent event, serialized
const RATE = 20, BURST = 40;     // sends per second, and the burst allowed
const MAX_BACKLOG = 1 << 20;     // bytes waiting on the socket before a send answers 'busy'
const MAX_DETAIL_NODES = 3000, MAX_DETAIL_DEPTH = 8, MAX_VALUE = 4096; // a child of <detail> is depth 1
const MAX_NESTED = 64;           // events inside events: beyond this the stream is nonsense and is resynchronized
const NAME_OK = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const PKG_ENTRIES = 64, PKG_ENTRY = 1 << 20, PKG_TOTAL = 4 << 20; // a connection package
const MAX_CERT_FILE = 1 << 20;
const HOLD_MS = 5 * 60 * 1000;   // how long the bytes of a file that needs a password stay in memory
const PING_MS = 30000;          // the keepalive ping, once it is switched on (the first one a full interval later)
const MAX_CONNECTS = 10, CONNECTS_PER_S = 1; // connect attempts a window may hold, and how fast they come back
const UNKNOWN = 9999999;         // what CoT writes for an unknown height or error (point.xsd)

// The types the page may send. Anything else (protocol negotiation, chat, file transfer) is refused here.
const TYPE_OK = [/^a-[a-z.]-[A-Za-z0-9-]{1,60}$/, /^b-m-[pr](-[A-Za-z0-9]+){0,5}$/, /^u-d-[a-z]+(-[a-z]+){0,2}$/, /^u-rb-a$/, /^t-x-d-d$/];
const HOW_OK = /^[a-z](-[a-z0-9]{1,4}){1,5}$/;

// Why a link closed. The raw code never reaches the page: unknown ones are FAILED. (No prototype: a code of
// 'constructor' or 'toString' must not find anything.)
const CLOSE_CODE = Object.assign(Object.create(null), {
  CLOSED: 'CLOSED', END: 'CLOSED',
  ECONNREFUSED: 'REFUSED', ENOTFOUND: 'NOT_FOUND', EAI_AGAIN: 'NOT_FOUND', ETIMEDOUT: 'TIMEOUT', TIMEOUT: 'TIMEOUT',
  EHOSTUNREACH: 'UNREACHABLE', ENETUNREACH: 'UNREACHABLE', EHOSTDOWN: 'UNREACHABLE', ENETDOWN: 'UNREACHABLE',
  ECONNRESET: 'RESET', EPIPE: 'RESET', ECONNABORTED: 'RESET',
  UNABLE_TO_GET_ISSUER_CERT: 'UNTRUSTED', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'UNTRUSTED', SELF_SIGNED_CERT_IN_CHAIN: 'UNTRUSTED',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'UNTRUSTED', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'UNTRUSTED', CERT_UNTRUSTED: 'UNTRUSTED',
  UNABLE_TO_GET_CRL: 'UNTRUSTED', INVALID_CA: 'UNTRUSTED',
  CERT_SIGNATURE_FAILURE: 'UNTRUSTED', CERT_REJECTED: 'UNTRUSTED', CERT_REVOKED: 'UNTRUSTED', CERT_CHAIN_TOO_LONG: 'UNTRUSTED',
  CERT_HAS_EXPIRED: 'SERVER_CERT_EXPIRED', CERT_NOT_YET_VALID: 'SERVER_CERT_EXPIRED',
  ERR_TLS_CERT_ALTNAME_INVALID: 'NAME_MISMATCH'
});
function closeCode(code) {
  const c = String(code || '');
  if (CLOSE_CODE[c]) return CLOSE_CODE[c];
  // Only an alert that is plainly about a certificate is read as the server refusing ours. A plain
  // handshake_failure says nothing about why, so it stays FAILED.
  if (/ALERT_(UNKNOWN_CA|BAD_CERTIFICATE|CERTIFICATE_(REQUIRED|UNKNOWN|EXPIRED|REVOKED)|DECRYPT_ERROR)/.test(c)) return 'CLIENT_REJECTED';
  if (/WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|UNEXPECTED_MESSAGE|HTTP_REQUEST|UNSUPPORTED_PROTOCOL|EPROTO/.test(c)) return 'NOT_TLS';
  if (/CERT|SIGNATURE|ISSUER|SUBTREE|KEYUSAGE|PURPOSE/.test(c)) return 'UNTRUSTED'; // anything else the chain check says
  return 'FAILED';
}

/* ---------- what is stored ---------- */
// Stand-ins for the tests (electron/cloudauth.js does the same).
let env = { file: null, encryption: null, tls: null, dialog: null, now: () => Date.now() };
const memory = { client: null }; // { certPem, keyPem } where the system offers no encryption: this session only
const storeFile = () => env.file || path.join(app.getPath('userData'), 'tak.json');
// Whether the system really encrypts. On Linux without a keyring, Electron falls back to "basic_text", which is
// a fixed key in the source of Chromium: that is not encryption, and the certificate stays in memory instead.
// Asked only where something is about to be stored: the question itself can open the system's keyring.
function canEncrypt() {
  const store = env.encryption || safeStorage;
  try {
    if (!store.isEncryptionAvailable()) return false;
    if (store.getSelectedStorageBackend && store.getSelectedStorageBackend() === 'basic_text') return false;
    return true;
  } catch (e) { return false; }
}
const enc = s => (env.encryption || safeStorage).encryptString(s).toString('base64');
const dec = s => (env.encryption || safeStorage).decryptString(Buffer.from(s, 'base64'));
const theDialog = () => env.dialog || dialog;
const theTls = () => env.tls || tls;
const now = () => env.now();
// A clock that only goes forward, for the rate limits: the wall clock can be put back while the app runs.
const tick = () => (env.tick ? env.tick() : performance.now());
function readStore() { try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')) || {}; } catch (e) { return {}; } }
function writeStore(st) {
  // inPlace: a file that cannot be renamed over is written over rather than the certificate lost; an unreadable
  // one reads as nothing stored, which only means importing it again.
  files.writeAtomic(storeFile(), JSON.stringify(st, null, 1), { inPlace: true });
  // The file holds the client certificate, encrypted: on a shared machine nobody else need even see it.
  try { fs.chmodSync(storeFile(), 0o600); } catch (e) { /* Windows, or a file system without modes */ }
}

const PEM_LINES = der => '-----BEGIN CERTIFICATE-----\n' + Buffer.from(der).toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '') + '\n-----END CERTIFICATE-----\n';
const cnOf = text => {
  const m = /(?:^|\n)CN=(.*)/.exec(String(text || ''));
  return String(m ? m[1] : String(text || '').split('\n')[0] || '').trim().slice(0, 128);
};
// What the page is told about a certificate: no serial, no path, nothing to identify the file by.
function summary(der) {
  const x = new crypto.X509Certificate(der);
  return { subject: cnOf(x.subject), issuer: cnOf(x.issuer), validTo: Date.parse(x.validTo) || 0, fingerprint: x.fingerprint256 };
}

/* What the page is told, and the one call it makes at every start: it must cost nothing on a device that has no
 * TAK certificate at all. Nothing of the system's secret store is touched unless something is really stored -
 * asking it whether it can encrypt is enough to bring up a keyring or Keychain prompt on Linux and macOS, and a
 * user who never set up TAK must never see one. */
function state() {
  const st = readStore();
  // A stored certificate that cannot be decrypted any more (the system's key is gone, another account, another
  // machine) is no certificate: the page is told there is none, rather than shown one that cannot be used.
  const usable = memory.client || (st.client && st.client.enc && readable(st.client.enc) ? st.client : null);
  return {
    client: (usable && usable.summary) || null,
    ca: (st.ca && Array.isArray(st.ca.summaries) ? st.ca.summaries : []).slice(0, 16),
    // false while the certificate is in memory for this session only (the page says so), and while there is none
    kept: !!(usable && !memory.client)
  };
}
const readable = text => { try { return !!JSON.parse(dec(text)).keyPem; } catch (e) { return false; } };

// The PEM the socket needs, or null when something is missing.
function credentials() {
  const st = readStore();
  const ca = st.ca && typeof st.ca.pem === 'string' ? st.ca.pem : '';
  let client = null;
  if (memory.client) client = memory.client;
  else if (st.client && st.client.enc) { try { client = JSON.parse(dec(st.client.enc)); } catch (e) { client = null; } }
  if (!client || !client.certPem || !client.keyPem || !ca) return null;
  return { certPem: client.certPem, keyPem: client.keyPem, caPem: ca, summary: (memory.client || st.client).summary || null };
}

// A client certificate and its key, checked but not yet stored: the leaf must match the key and must not have
// expired. Checking and storing are apart so that a connection package can store both its files or neither.
function readyClient(certs, keyDer) {
  if (!keyDer || !certs.length) return { error: 'bad_file' };
  let key;
  try { key = crypto.createPrivateKey({ key: Buffer.from(keyDer), format: 'der', type: 'pkcs8' }); } catch (e) { return { error: 'bad_file' }; }
  const leafAt = certs.findIndex(der => { try { return new crypto.X509Certificate(der).checkPrivateKey(key); } catch (e) { return false; } });
  if (leafAt < 0) return { error: 'bad_file' };
  const leaf = summary(certs[leafAt]);
  if (leaf.validTo && leaf.validTo < now()) return { error: 'expired' };
  const chain = [certs[leafAt]].concat(certs.filter((c, i) => i !== leafAt));
  // Electron's TLS takes PEM only: a DER buffer in `cert` is an error and one in `ca` is ignored without a word.
  return { client: { certPem: chain.map(PEM_LINES).join(''), keyPem: key.export({ format: 'pem', type: 'pkcs8' }).toString(), summary: leaf } };
}
// The server's CA, checked: at least one certificate that is one. It is public, so it is stored as it stands.
function readyCa(certs) {
  const good = certs.filter(der => { try { return new crypto.X509Certificate(der).ca; } catch (e) { return false; } });
  if (!good.length) return { error: 'bad_file' };
  // Only the certificates that passed the check are kept, so that what the page shows and what the socket
  // trusts are the same list.
  const kept = good.slice(0, 16);
  return { ca: { pem: kept.map(PEM_LINES).join(''), summaries: kept.map(summary) } };
}
// Both, or whichever of them was read, written in one go.
function keep(parts) {
  const st = readStore();
  if (parts.ca) st.ca = parts.ca;
  if (parts.client) {
    if (!canEncrypt()) { memory.client = parts.client; delete st.client; } // this session only
    else { memory.client = null; st.client = { enc: enc(JSON.stringify({ certPem: parts.client.certPem, keyPem: parts.client.keyPem })), summary: parts.client.summary, at: now() }; }
  }
  writeStore(st);
  return { ok: true };
}
const keepClient = (certs, keyDer) => { const r = readyClient(certs, keyDer); return r.error ? r : keep({ client: r.client }); };
const keepCa = certs => { const r = readyCa(certs); return r.error ? r : keep({ ca: r.ca }); };

const pinKey = (host, port) => String(host).toLowerCase() + ':' + port;
const pins = () => { const p = readStore().pins; return p && typeof p === 'object' ? p : {}; };
function keepPin(host, port, fingerprint) {
  const st = readStore();
  st.pins = Object.assign({}, pins());
  st.pins[pinKey(host, port)] = fingerprint;
  writeStore(st);
}

// Everything goes: the open links, the certificates (on disk and in memory), the pins, the bytes of a file that
// was waiting for its password, and the certificates remembered for the fingerprint dialog. A dialog that is open
// while this happens cannot write its pin back afterwards (the count below tells it that it was forgotten).
let forgotten = 0;
function forget() {
  links.forEach((link, id) => close(id, link, 'CLOSED'));
  forgotten++;
  memory.client = null;
  pending.clear();
  refused.clear();
  attempts.clear();
  try { fs.unlinkSync(storeFile()); } catch (e) { writeStore({}); }
  return { ok: true };
}

/* ---------- reading the files the user picks ---------- */
// A .p12, a PEM bundle or a DER certificate. Throws nothing: it answers with a code.
async function readCertFile(buf, password) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (!data.length || data.length > MAX_CERT_FILE) return { error: 'bad_file' };
  const head = data.toString('latin1', 0, Math.min(data.length, 4096));
  try {
    if (head.includes('-----BEGIN ')) return p12.pem(data, password);
    if (data[0] !== 0x30) return { error: 'bad_file' }; // neither PEM text nor anything DER: nothing to ask about
    try { new crypto.X509Certificate(data); return { certs: [data], key: null, macOk: true }; } catch (e) { /* not one certificate: a .p12 then */ }
    return await p12.read(data, password);
  } catch (e) {
    return { error: e && e.code === 'bad_password' ? 'bad_password' : 'bad_file' };
  }
}

// The two passwords tried before the user is asked: none, and the documented default of the TAK tools.
const TRY_PASSWORDS = ['', 'atakatak'];
const pending = new Map(); // webContents id -> { kind, buf, at, tries } : bytes of a file that needs a password
const MAX_TRIES = 5;       // wrong passwords before the file is let go

function hold(id, kind, buf) {
  pending.set(id, { kind, buf, at: now(), tries: 0, busy: false });
  setTimeout(() => { const p = pending.get(id); if (p && now() - p.at >= HOLD_MS - 1) pending.delete(id); }, HOLD_MS).unref();
}

// Reading a file takes a while (the password derivations), and the user may press Forget while it runs: then
// what was asked for is no longer wanted, and nothing is stored. `era` is the count taken before the wait.
async function useFile(kind, buf, password, era) {
  const r = await readCertFile(buf, password);
  if (r.error) return r;
  if (era !== undefined && era !== forgotten) return { canceled: true };
  if (kind === 'client') return keepClient(r.certs, r.key);
  return keepCa(r.certs);
}

/* ---------- the connection package an administrator hands out ---------- */
// A stored-and-deflated zip reader of its own, with the caps of a hostile file: electron/files.js reads projects,
// not archives, and the page's reader (js/fileimports.js) is not in this process.
function zipEntries(buf) {
  const end = (() => {
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
    return -1;
  })();
  if (end < 0) return null;
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < Math.min(count, PKG_ENTRIES); i++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) return out;
    const nameLen = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), comment = buf.readUInt16LE(at + 32);
    const e = {
      name: buf.toString('utf8', at + 46, at + 46 + nameLen).replace(/\\/g, '/'),
      method: buf.readUInt16LE(at + 10), csize: buf.readUInt32LE(at + 20), size: buf.readUInt32LE(at + 24),
      at: buf.readUInt32LE(at + 42)
    };
    if (e.name.length <= 256 && !/(^|\/)\.\.(\/|$)/.test(e.name)) out.push(e);
    at += 46 + nameLen + extra + comment;
  }
  return out;
}
function zipRead(buf, e, max) {
  if (e.size > max || e.csize > max) return null;
  const h = e.at;
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) return null;
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
  if (start + e.csize > buf.length) return null;
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method !== 8) return null;
  try { return zlib.inflateRawSync(data, { maxOutputLength: max }); } catch (err) { return null; }
}

// config.pref, read once from front to back: no pattern that could take longer the more <entry> elements a
// hostile file holds, and only the first 64 KB of it is looked at at all.
const PREF_MAX = 64 * 1024, PREF_ENTRIES = 200;
const unescapeXml = s => String(s).replace(/&(lt|gt|quot|apos|amp|#x?[0-9a-fA-F]{1,6});/g, (whole, what) => {
  if (what[0] !== '#') return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[what];
  const code = what[1] === 'x' || what[1] === 'X' ? parseInt(what.slice(2), 16) : parseInt(what.slice(1), 10);
  return code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
});
function prefEntries(text) {
  const out = new Map();
  const src = text.length > PREF_MAX ? text.slice(0, PREF_MAX) : text;
  let at = 0;
  while (out.size < PREF_ENTRIES) {
    const open = src.indexOf('<entry', at);
    if (open < 0) break;
    const tagEnd = src.indexOf('>', open);
    if (tagEnd < 0) break;
    const tag = src.slice(open, tagEnd);
    at = tagEnd + 1;
    const key = /\bkey="([^"]{1,64})"/.exec(tag);
    if (!key) continue;
    let value;
    if (/\/$/.test(tag)) { // <entry key=".." value=".."/> : it has no text, and does not reach to the next </entry>
      const inTag = /\bvalue="([^"]{0,1024})"/.exec(tag);
      value = inTag ? inTag[1] : '';
    } else {
      const close = src.indexOf('</entry>', at);
      value = close < 0 || close - at > 1024 ? '' : src.slice(at, close);
      if (close >= 0) at = close + 8;
    }
    // A password is taken as it stands: spaces in one are part of it. Everything else is written by hand into a
    // pretty-printed file, so its white space is layout.
    if (!out.has(key[1])) out.set(key[1], /password/i.test(key[1]) ? unescapeXml(value) : unescapeXml(value).trim());
  }
  return out;
}
const baseName = p => String(p || '').split(/[\\/]/).pop().toLowerCase();

// The password the package names, then the two that need no naming: the documented default, and none at all
// (some packages leave the entry out, or hold a file that is not encrypted).
async function readTried(buf, named) {
  const tries = [];
  [named, String(named || '').trim(), 'atakatak', ''].forEach(pw => { if (typeof pw === 'string' && !tries.includes(pw)) tries.push(pw); });
  let last = { error: 'bad_file' };
  for (const pw of tries) {
    last = await readCertFile(buf, pw);
    if (!last.error || last.error !== 'bad_password') return last;
  }
  return last;
}

// config.pref plus the two .p12 files it names. Stream 0 only: the others are another server's.
async function readPackage(buf, era) {
  if (buf.length > PKG_TOTAL) return { error: 'too_large' };
  const entries = zipEntries(buf);
  if (!entries) return { error: 'bad_file' };
  const prefEntry = entries.find(e => baseName(e.name) === 'config.pref' || /\.pref$/i.test(e.name));
  if (!prefEntry) return { error: 'bad_file' };
  const prefBuf = zipRead(buf, prefEntry, PKG_ENTRY);
  if (!prefBuf) return { error: 'bad_file' };
  const pref = prefEntries(prefBuf.toString('utf8'));
  const value = key => pref.get(key) || '';
  const m = /^([^:]{1,253}):(\d{1,5}):([a-z]{1,8})$/i.exec(value('connectString0'));
  if (!m) return { error: 'bad_file' };
  const host = m[1], port = Number(m[2]);
  if (m[3].toLowerCase() !== 'ssl') return { error: 'not_tls' };
  if (!(net.isIP(host) || HOSTNAME.test(host)) || !(port >= 1 && port <= 65535)) return { error: 'bad_file' };
  const named = (key, fallback) => {
    const want = baseName(value(key));
    const pick = want && entries.find(e => baseName(e.name) === want && /\.(p12|pfx|pem|crt|cer)$/i.test(e.name));
    return pick || fallback();
  };
  const p12s = entries.filter(e => /\.(p12|pfx)$/i.test(e.name));
  const caEntry = named('caLocation0', () => p12s.find(e => /trust/i.test(e.name)));
  const clientEntry = named('certificateLocation0', () => p12s.find(e => e !== caEntry));
  if (!caEntry || !clientEntry) return { error: 'bad_file' };
  let total = 0;
  const bytes = e => { const b = zipRead(buf, e, PKG_ENTRY); total += b ? b.length : 0; return total <= PKG_TOTAL ? b : null; };
  const caBuf = bytes(caEntry), clientBuf = bytes(clientEntry);
  if (!caBuf || !clientBuf) return { error: 'bad_file' };
  // Both files are read and checked before either is kept: a package with a good truststore and a client
  // certificate that has expired (or whose password is wrong) leaves what was there untouched.
  const was = era === undefined ? forgotten : era;
  const caRead = await readTried(caBuf, value('caPassword0'));
  if (caRead.error) return { error: caRead.error };
  const clientRead = await readTried(clientBuf, value('clientPassword0'));
  if (clientRead.error) return { error: clientRead.error };
  const ca = readyCa(caRead.certs);
  if (ca.error) return { error: ca.error };
  const client = readyClient(clientRead.certs, clientRead.key);
  if (client.error) return { error: client.error };
  if (was !== forgotten) return { canceled: true }; // Forget, while the package was being read
  keep({ ca: ca.ca, client: client.client });
  return { ok: true, host, port, name: (value('description0') || host).slice(0, 64), state: state() };
}

/* ---------- the link ---------- */
const links = new Map();       // webContents id -> the open link
const watched = new WeakSet(); // windows whose reload and close end their link
const refused = new Map();     // 'host:port' -> the peer seen at the last refused handshake (for confirmPin)
const attempts = new Map();    // webContents id -> { left, at }: how many connects this window has in hand
// The same bucket as TakPlugin.java: ten to start with, one more every second.
function tooMany(id) {
  const t = tick();
  const was = attempts.get(id) || { left: MAX_CONNECTS, at: t };
  const left = Math.min(MAX_CONNECTS, was.left + ((t - was.at) / 1000) * CONNECTS_PER_S);
  attempts.set(id, { left: Math.max(0, left - 1), at: t });
  return left < 1;
}
const decoder = new TextDecoder('utf-8');

const peerOf = cert => ({
  subject: cnOf((cert && (cert.subject && cert.subject.CN)) || ''),
  validTo: Date.parse(cert && (cert.valid_to || cert.validTo)) || 0,
  fingerprint: String((cert && cert.fingerprint256) || '')
});

function close(id, only, code, peer) {
  const link = links.get(id);
  if (!link || (only && link !== only)) return;
  links.delete(id);
  link.closed = true;
  clearTimeout(link.flushTimer); clearInterval(link.pingTimer); clearTimeout(link.timer);
  try { link.sock.destroy(); } catch (e) { /* closed already */ }
  if (code && !link.quiet && !link.sender.isDestroyed()) link.sender.send('tak:status', link.token, Object.assign({ state: 'closed', code }, peer ? { peer } : {}));
}

function open(wc, { token, host, port }) {
  // Asked before anything is given up: a page that asks faster than its own reconnect ever would is told no, and
  // the link it already has keeps running.
  if (tooMany(wc.id)) {
    setImmediate(() => { if (!wc.isDestroyed()) wc.send('tak:status', token, { state: 'closed', code: 'FAILED' }); });
    return { ok: true };
  }
  const quiet = links.get(wc.id);
  if (quiet) { quiet.quiet = true; close(wc.id, quiet); } // one link per window, and no status event for the old one
  const link = Object.assign(framing(), {
    token, sender: wc, host, port, sock: null, closed: false, open: false, paused: false, pauses: 0,
    pending: [], bytes: 0, dropped: 0, flushTimer: null, pingTimer: null, timer: null,
    peer: null, why: '', pinned: false, bucket: BURST, filled: tick()
  });
  links.set(wc.id, link);
  const creds = credentials();
  if (!creds) { setImmediate(() => close(wc.id, link, 'NO_CERT')); return { ok: true }; }
  if (creds.summary && creds.summary.validTo && creds.summary.validTo < now()) { setImmediate(() => close(wc.id, link, 'CLIENT_CERT_EXPIRED')); return { ok: true }; }

  const pin = pins()[pinKey(host, port)] || '';
  const byName = !net.isIP(host);
  // The chain is checked by TLS itself; this decides on the name. A pin stands beside that check, never instead
  // of it: a pinned certificate still has to lead to the user's CA.
  const identity = (hostname, cert) => {
    link.peer = peerOf(cert);
    if (pin) {
      if (pin === link.peer.fingerprint) { link.pinned = true; return undefined; }
      link.why = 'PIN_CHANGED';
      return Object.assign(new Error('pin'), { code: 'PIN_CHANGED' });
    }
    const err = tls.checkServerIdentity(host, cert);
    if (err) { link.why = 'NAME_MISMATCH'; return err; }
    return undefined;
  };
  const sock = link.sock = theTls().connect({
    host, port, ca: creds.caPem, cert: creds.certPem, key: creds.keyPem,
    minVersion: 'TLSv1.2', servername: byName ? host : undefined, checkServerIdentity: identity
  });
  // The one timer covers the name lookup, the connection and the handshake together.
  link.timer = setTimeout(() => ended('TIMEOUT'), env.timeout || CONNECT_TIMEOUT);
  link.timer.unref();

  function ended(code) {
    if (link.closed) return;
    const mapped = closeCode(code);
    // Once the handshake was reported open, the certificate questions are behind us: what comes now is the link
    // breaking. TLS 1.3 is the exception: the server's refusal of the client certificate arrives after the
    // handshake, and that is what it stays.
    const why = link.open ? (mapped === 'CLIENT_REJECTED' || mapped === 'CLOSED' ? mapped : 'RESET') : (link.why || mapped);
    const peer = !link.open && (why === 'NAME_MISMATCH' || why === 'PIN_CHANGED') && link.peer ? link.peer : null;
    // What confirmPin shows, kept in memory only: the certificate the server sent at this refused handshake. A
    // later refusal replaces it; a chain that does not lead to the user's CA leaves nothing to confirm (a
    // fingerprint must never stand in for the CA); a network failure leaves the question as it was.
    if (peer) refused.set(pinKey(host, port), { peer, why, before: pin });
    else if (why === 'UNTRUSTED' || why === 'SERVER_CERT_EXPIRED') refused.delete(pinKey(host, port));
    flush();
    close(wc.id, link, why, peer);
  }
  const flush = () => flushTo(link);

  sock.on('secureConnect', () => {
    if (link.closed) return;
    clearTimeout(link.timer);
    sock.setKeepAlive(true, KEEPALIVE_MS);
    sock.setNoDelay(true);
    // A resumed session skips checkServerIdentity in Electron's TLS, so the peer is checked again here. No session
    // is ever handed to connect(), so this is a second line, not the first.
    const x = sock.getPeerX509Certificate && sock.getPeerX509Certificate();
    const seen = x ? { subject: cnOf(x.subject), validTo: Date.parse(x.validTo) || 0, fingerprint: x.fingerprint256 } : null;
    if (!sock.authorized || !seen || (pin && pin !== seen.fingerprint) || (link.peer && link.peer.fingerprint && link.peer.fingerprint !== seen.fingerprint)) {
      link.peer = seen || link.peer;
      link.why = pin ? 'PIN_CHANGED' : 'FAILED';
      ended('FAILED');
      return;
    }
    link.peer = seen;
    link.open = true;
    refused.delete(pinKey(host, port)); // the handshake went through: there is nothing left to confirm
    if (!link.sender.isDestroyed()) link.sender.send('tak:status', token, { state: 'open', peer: seen, pinned: !!pin });
  });
  sock.on('data', chunk => { if (!link.closed) frame(link, chunk); });
  sock.on('error', err => ended(err && err.code));
  sock.on('close', () => ended('CLOSED'));
  return { ok: true };
}

// Events reach the page in batches, never one message per event. What a page that is not keeping up cannot take
// is dropped oldest first and counted, so a busy picture cannot fill this process's memory.
function flushTo(link) {
  link.flushTimer = null;
  // The page gives no sign that it has taken a batch, so reading starts again with the next one rather than when
  // the page says it is ready. That is as much backpressure as a window can give.
  if (link.paused) { link.paused = false; try { link.sock.resume(); } catch (e) { /* closed */ } }
  if (!link.pending.length && !link.dropped) return;
  const events = link.pending.map(b => decoder.decode(b));
  const dropped = link.dropped;
  link.pending = []; link.bytes = 0; link.dropped = 0;
  if (!link.sender.isDestroyed()) link.sender.send('tak:events', link.token, events, dropped);
}
function deliver(link, bytes) {
  link.pending.push(bytes);
  link.bytes += bytes.length;
  // More than a batch's worth is waiting: stop taking the server's bytes before anything has to be thrown away.
  if (!link.paused && link.sock && (link.pending.length > MAX_PENDING_EVENTS / 4 || link.bytes > MAX_PENDING_BYTES / 4)) {
    link.paused = true;
    link.pauses++;
    try { link.sock.pause(); } catch (e) { link.paused = false; }
  }
  while (link.pending.length > MAX_PENDING_EVENTS || (link.bytes > MAX_PENDING_BYTES && link.pending.length > 1)) {
    link.bytes -= link.pending.shift().length;
    link.dropped++;
  }
  if (!link.flushTimer) { link.flushTimer = setTimeout(() => flushTo(link), BATCH_MS); link.flushTimer.unref(); }
}

/* ---------- framing the stream ----------
 * Everything here works on bytes, never on decoded text: a multi-byte character split across two reads must not
 * break an event. It is a small tokenizer rather than a search for '</event>', because a stream can hold things
 * that a search gets wrong and never recovers from: an event that closes itself (<event .../>), the words
 * "<event" inside a comment or a CDATA section, a close tag written '</event >', and nested events
 * (telestration), which must not end the outer one. The same rules are in TakPlugin.java.
 *
 * Outside an event, bytes are thrown away. Inside one, everything is kept until it closes. Anything that runs
 * past MAX_EVENT - an event, a tag, a comment, a CDATA section or a quote that never ends, inside an event or
 * between events - is dropped and counted at once, and the reader then waits for a point it can trust again: an
 * XML declaration, or an <event> tag that carries a uid. While it is waiting it enters nothing: a comment or a
 * CDATA section cannot start there, because the bytes that opened one may well be part of what was dropped.
 * That is what keeps a stream of rubbish from silencing the link for good: whatever came before, events arrive
 * again within MAX_EVENT bytes, plus one read and one event.
 *
 * A declaration inside an unfinished event is a point to trust by itself: the server has started a new document,
 * so what was being collected is gone. When a long event is dropped, an event nested inside what is left of it
 * can come out as an event of its own - it carries a uid and reads as one, and passing it on is better than
 * waiting for the next declaration. */
const TEXT = 0, TAG = 1, COMMENT = 2, CDATA = 3, PI = 4;
const EVENT = Buffer.from('event'), COMMENT_OPEN = Buffer.from('<!--'), COMMENT_END = Buffer.from('-->');
const CDATA_OPEN = Buffer.from('<![CDATA['), CDATA_END = Buffer.from(']]>');
const PI_END = Buffer.from('?>'), DECL_OPEN = Buffer.from('<?xml');
const AFTER_TAG = new Set([0x20, 0x09, 0x0d, 0x0a, 0x3e, 0x2f]); // space, tab, CR, LF, '>', '/'
const isWs = c => c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a;
const same = (buf, at, tag) => at + tag.length <= buf.length && buf.compare(tag, 0, tag.length, at, at + tag.length) === 0;
const START_ROOM = 8192, READ_MAX = 65536; // what the reader starts with, and the most it looks at in one go

// The reader's state, which has to survive between reads. `buf` is a buffer that grows: reads are appended to it
// rather than a new buffer being made for each, which matters when they arrive a few bytes at a time.
const framing = () => ({ buf: Buffer.alloc(START_ROOM), len: 0, pos: 0, start: -1, depth: 0, skipping: false, mode: TEXT, quote: 0, tagAt: -1, long: 0 });

function append(link, chunk) {
  if (link.len + chunk.length > link.buf.length) {
    const grown = Buffer.alloc(Math.max(link.len + chunk.length, link.buf.length * 2, START_ROOM));
    link.buf.copy(grown, 0, 0, link.len);
    link.buf = grown;
  }
  chunk.copy(link.buf, link.len);
  link.len += chunk.length;
}

// A read of any size, taken in pieces of at most READ_MAX: the caps are then checked at least that often,
// whatever the socket hands over at once.
function frame(link, chunk) {
  if (chunk.length > READ_MAX) {
    for (let at = 0; at < chunk.length; at += READ_MAX) frameOne(link, chunk.subarray(at, at + READ_MAX));
    return;
  }
  frameOne(link, chunk);
}
function frameOne(link, chunk) {
  append(link, chunk);
  const b = link.buf.subarray(0, link.len); // (a view: nothing is copied, and the length does not change below)
  for (;;) {
    if (link.mode === COMMENT || link.mode === CDATA || link.mode === PI) {
      const mark = link.mode === COMMENT ? COMMENT_END : (link.mode === CDATA ? CDATA_END : PI_END);
      const at = b.indexOf(mark, link.pos);
      const upto = at < 0 ? Math.max(link.pos, b.length - (mark.length - 1)) : at + mark.length;
      link.long += upto - link.pos;
      link.pos = upto;
      if (at < 0) break;
      link.mode = TEXT;
      link.long = 0;
      continue;
    }
    if (link.mode === TAG) {
      let i = link.pos, closed = false, broken = false;
      while (i < b.length) {
        const c = b[i++];
        if (link.quote) { if (c === link.quote) link.quote = 0; continue; }
        if (c === 0x22 || c === 0x27) { link.quote = c; continue; }
        if (c === 0x3e) { closed = true; break; } // '>'
        // '<' cannot stand in a tag or an attribute value: the tag is nonsense, and whatever starts here is the
        // next thing to read (this is what lets the reader find its place again in a stream of rubbish).
        if (c === 0x3c) { i--; broken = true; break; }
      }
      link.pos = i;
      if (broken) { link.mode = TEXT; link.quote = 0; link.tagAt = -1; continue; }
      if (!closed) break;
      link.mode = TEXT;
      endTag(link, b, i);
      continue;
    }
    const lt = b.indexOf(0x3c, link.pos); // '<'
    if (lt < 0) { link.pos = b.length; break; }
    const what = classify(b, lt);
    if (what === 'need') { link.pos = lt; break; }
    // While it is waiting for a point to trust, the reader enters nothing: only a declaration or an event tag
    // means anything, and everything else is one byte to step over.
    if (link.skipping && what !== 'decl' && !(what === 'tag' && same(b, lt + 1, EVENT) && AFTER_TAG.has(b[lt + 6]))) {
      if (what === 'tag' && b.length - lt < 7) { link.pos = lt; break; } // (not enough to tell yet)
      link.pos = lt + 1;
      continue;
    }
    if (what === 'comment' || what === 'cdata') {
      link.pos = lt + (what === 'comment' ? COMMENT_OPEN.length : CDATA_OPEN.length);
      link.mode = what === 'comment' ? COMMENT : CDATA;
      link.long = 0;
      continue;
    }
    if (what === 'decl' && link.depth > 0) { // a new document: whatever was open is lost
      link.dropped++;
      link.depth = 0; link.start = -1; link.skipping = false;
    } else if (what === 'decl') {
      link.skipping = false; // a declaration is a point to trust again
    }
    if (what === 'decl' || what === 'pi') { link.pos = lt + 2; link.mode = PI; link.long = 0; continue; }
    link.tagAt = lt; link.pos = lt + 1; link.quote = 0; link.mode = TAG;
  }
  bound(link);
}

// What begins at '<': a comment, a CDATA section, an XML declaration, another processing instruction, an
// ordinary tag, or not enough bytes yet to tell them apart.
function classify(b, lt) {
  const left = b.length - lt;
  if (left < 2) return 'need';
  if (b[lt + 1] === 0x21) { // '!'
    if (left < COMMENT_OPEN.length) return 'need';
    if (same(b, lt, COMMENT_OPEN)) return 'comment';
    if (b[lt + 2] === 0x5b) return left < CDATA_OPEN.length ? 'need' : (same(b, lt, CDATA_OPEN) ? 'cdata' : 'tag');
    return 'tag'; // <!DOCTYPE and the like: read as a tag, and left to the page's parser to refuse
  }
  // '<?': it ends at '?>', whatever quotes it holds. A declaration is '<?xml' and then white space; '<?xmlfoo?>'
  // is a processing instruction like any other.
  if (b[lt + 1] === 0x3f) {
    if (left < DECL_OPEN.length + 1) return 'need';
    return same(b, lt, DECL_OPEN) && isWs(b[lt + DECL_OPEN.length]) ? 'decl' : 'pi';
  }
  return 'tag';
}

// A tag that has just been read in full, from link.tagAt to `end`: <event ...>, <event .../>, </event> or
// anything else, which does not concern the framing.
function endTag(link, b, end) {
  const at = link.tagAt, len = end - at;
  link.tagAt = -1;
  if (b[at + 1] === 0x2f) { // '</'
    if (len < 8 || !same(b, at + 2, EVENT)) return;
    for (let i = at + 7; i < end - 1; i++) if (!isWs(b[i])) return; // </eventual> and the like
    if (!link.depth) return; // a close with nothing open
    if (--link.depth) return;
    if (link.start >= 0) done(link, b, link.start, end);
    link.start = -1;
    return;
  }
  if (len < 7 || !same(b, at + 1, EVENT) || !AFTER_TAG.has(b[at + 6])) return;
  const selfClosing = b[end - 2] === 0x2f;
  if (link.skipping) {
    // Only an event that looks like one in its own right brings the reader back after something was dropped.
    if (!hasUid(b, at, end)) return;
    link.skipping = false;
    if (selfClosing) { done(link, b, at, end); return; }
    link.depth = 1; link.start = at;
    return;
  }
  if (selfClosing) { // it opens nothing; on its own it is a whole event
    if (!link.depth) done(link, b, at, end);
    return;
  }
  if (!link.depth) link.start = at;
  link.depth++;
  if (link.depth > MAX_NESTED) { link.dropped++; lose(link); } // nothing real nests that deep
}
const hasUid = (b, at, end) => /[\s'"]uid\s*=/.test(b.toString('latin1', at, Math.min(end, at + 4096)));
// An event that is complete: handed to the page, or counted as dropped when it is larger than may be passed on.
function done(link, b, from, to) {
  if (to - from > MAX_EVENT) link.dropped++;
  else deliver(link, Buffer.from(b.subarray(from, to)));
}

// Give up on what is being collected and wait for a point to trust again.
function lose(link) {
  link.depth = 0; link.start = -1; link.skipping = true;
  link.mode = TEXT; link.quote = 0; link.tagAt = -1; link.long = 0;
}
// What the reader may take before it gives up: one event, one tag, one comment or CDATA section. Inside an event
// that is counted from where the event began; between events, a section's own bytes are counted, because they
// are thrown away as they are read. Past the cap it is dropped, counted, and the reader starts looking for a
// point to trust again.
function bound(link) {
  const from = link.start >= 0 ? link.start : (link.mode === TAG ? link.tagAt : link.pos);
  if (link.pos - from > MAX_EVENT || link.long > MAX_EVENT) {
    link.dropped++;
    lose(link);
    trim(link, link.pos);
    return;
  }
  trim(link, Math.max(0, Math.min(from, link.pos)));
}
function trim(link, upto) {
  if (upto <= 0) return;
  if (upto >= link.len) link.len = 0;
  else { link.buf.copyWithin(0, upto, link.len); link.len -= upto; }
  link.pos = Math.max(0, link.pos - upto);
  if (link.start >= 0) link.start = Math.max(0, link.start - upto);
  if (link.tagAt >= 0) link.tagAt = Math.max(0, link.tagAt - upto);
  // After a long event the room it needed is given back.
  if (link.buf.length > READ_MAX && link.len < START_ROOM) {
    const small = Buffer.alloc(START_ROOM);
    link.buf.copy(small, 0, 0, link.len);
    link.buf = small;
  }
}

/* ---------- writing one event ---------- */
// XML 1.0 forbids most control characters outright; lone surrogates cannot be encoded. Both are dropped, then the
// five markup characters are escaped. Nothing a caller passes can become markup.
const clean = s => String(s).replace(/[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
// Tab, newline and carriage return are written as numbers: a reader turns the characters themselves into spaces
// inside an attribute, and a callsign must come out of the stream as it went in.
const esc = s => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const unknownOver = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= UNKNOWN ? v : UNKNOWN);
const error = v => { const n = unknownOver(v); return n < 0 ? UNKNOWN : n; }; // an error cannot be less than none
const stamp = t => new Date(t).toISOString();

// The detail the page hands over, written node by node. Anything that does not keep to the rules is refused, not
// quietly left out: "sent" has to mean that what the page asked for went, and all of it. Building stops as soon
// as it is past what may be sent, so a hostile page cannot make this process put a hundred megabytes together
// before the size is looked at. Answers { xml } or { error }. (The same rules are in TakPlugin.java.)
function detailXml(nodes) {
  let count = 0, size = 0, bad = '';
  const one = (node, depth) => {
    if (bad) return '';
    if (!node || typeof node !== 'object' || Array.isArray(node)) { bad = 'bad_event'; return ''; }
    if (depth > MAX_DETAIL_DEPTH || ++count > MAX_DETAIL_NODES) { bad = 'bad_event'; return ''; }
    if (size > MAX_SEND) { bad = 'too_large'; return ''; }
    const name = String(node.name || '');
    // Never an event inside an event: the stream is framed on those tags, and the page has no business writing
    // one. Namespace declarations are not ours to set either.
    if (!NAME_OK.test(name) || name.toLowerCase() === 'event') { bad = 'bad_event'; return ''; }
    const attrs = node.attrs && typeof node.attrs === 'object' && !Array.isArray(node.attrs) ? node.attrs : {};
    let out = '<' + name;
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (!NAME_OK.test(k) || /^xmlns(:|$)/i.test(k)) { bad = 'bad_event'; return ''; }
      // A value the page has not got is written as an empty one, as the Android side writes it.
      const value = v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v)); // a number, a flag, a list: as JSON
      if (value === undefined) continue;
      if (value.length > MAX_VALUE) { bad = 'bad_event'; return ''; }
      out += ' ' + k + '="' + esc(value) + '"';
    }
    const kids = Array.isArray(node.kids) ? node.kids : [];
    const raw = node.text == null ? '' : (typeof node.text === 'string' ? node.text : JSON.stringify(node.text));
    if (raw === undefined || raw.length > MAX_VALUE) { bad = 'bad_event'; return ''; }
    const text = esc(raw);
    size += out.length + text.length;
    const inner = size > MAX_SEND ? '' : kids.map(k => one(k, depth + 1)).join('');
    if (bad) return '';
    if (!inner && !text) return out + '/>';
    return out + '>' + text + inner + '</' + name + '>';
  };
  if (nodes != null && !Array.isArray(nodes)) return { error: 'bad_event' };
  const out = (Array.isArray(nodes) ? nodes : []).map(n => one(n, 1));
  return bad ? { error: bad } : { xml: out.join('') };
}

// A Wire from the page (js/cot.js) checked value by value, then written here: the page never hands over XML.
function eventXml(w, at) {
  if (!w || typeof w !== 'object') return { error: 'bad_event' };
  // A uid goes out as the page gave it or not at all: one holding a control character, a lone surrogate or
  // anything else XML cannot carry is refused, never quietly changed into another uid.
  const uid = typeof w.uid === 'string' ? w.uid : '';
  if (!uid || uid.length > 128 || /[\0-\x1F\x7F]/.test(uid) || clean(uid) !== uid) return { error: 'bad_event' };
  const type = typeof w.type === 'string' ? w.type : '';
  if (!type || type.length > 64 || !TYPE_OK.some(re => re.test(type))) return { error: 'bad_event' };
  // No `how` at all is the usual case (the page does not always know); one that is not a how is refused.
  const how = w.how == null || w.how === '' ? 'h-g-i-g-o' : w.how;
  if (typeof how !== 'string' || !HOW_OK.test(how)) return { error: 'bad_event' };
  const stale = w.staleS;
  if (!Number.isInteger(stale) || stale < 5 || stale > 2592000) return { error: 'bad_event' };
  const lat = num(w.lat, null), lon = num(w.lon, null);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { error: 'bad_event' };
  // A height or an error that is missing, is not a number, or is past what CoT can say, is unknown - which CoT
  // writes as 9999999. Those are not a reason to refuse an event.
  const hae = unknownOver(w.hae), ce = error(w.ce), le = error(w.le);
  const detail = detailXml(w.detail);
  if (detail.error) return { error: detail.error };
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<event version="2.0" uid="' + esc(uid) + '" type="' + esc(type) + '" how="' + esc(how) + '"'
    + ' time="' + stamp(at) + '" start="' + stamp(at) + '" stale="' + stamp(at + stale * 1000) + '">'
    + '<point lat="' + lat.toFixed(7) + '" lon="' + lon.toFixed(7) + '" hae="' + hae.toFixed(1) + '" ce="' + ce.toFixed(1) + '" le="' + le.toFixed(1) + '"/>'
    + '<detail>' + detail.xml + '</detail></event>\n';
  if (Buffer.byteLength(xml) > MAX_SEND) return { error: 'too_large' };
  return { xml };
}

function send(id, token, wire) {
  const link = links.get(id);
  if (!link || link.token !== token || !link.open || link.closed) return { error: 'closed' };
  const t = tick();
  link.bucket = Math.min(BURST, link.bucket + ((t - link.filled) / 1000) * RATE);
  link.filled = t;
  if (link.bucket < 1) return { error: 'rate' };
  // The bucket pays for the attempt, not for the event: a page that sends nonsense as fast as it can is held to
  // the same rate as one that sends events.
  link.bucket -= 1;
  if (link.sock.writableLength > MAX_BACKLOG) return { error: 'busy' };
  const out = eventXml(wire, now());
  if (out.error) return { error: out.error };
  try { link.sock.write(out.xml); } catch (e) { return { error: 'closed' }; }
  return { ok: true };
}

// The keepalive ping, written here and nowhere else: t-x-c-t is not a type the page may send, so it has a path
// of its own rather than a hole in the list of types. It says nothing but "still here": position 0,0 with
// everything unknown.
const pingXml = (uid, at) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<event version="2.0" uid="' + esc(uid) + '" type="t-x-c-t" how="h-g-i-g-o"'
  + ' time="' + stamp(at) + '" start="' + stamp(at) + '" stale="' + stamp(at + PING_MS * 2) + '">'
  + '<point lat="0.0000000" lon="0.0000000" hae="9999999.0" ce="9999999.0" le="9999999.0"/><detail/></event>\n';

// A message, so it is off until the user switches it on, and the first one goes a full interval later.
function ping(id, token, on) {
  const link = links.get(id);
  if (!link || link.token !== token) return { error: 'closed' };
  clearInterval(link.pingTimer);
  link.pingTimer = null;
  if (!on) return { ok: true };
  if (!link.pingUid) link.pingUid = crypto.randomBytes(8).toString('hex') + '-ping';
  const beat = () => {
    if (link.closed || !link.open) return;
    try { link.sock.write(pingXml(link.pingUid, now())); } catch (e) { /* the close event follows */ }
  };
  link.pingTimer = setInterval(beat, env.pingMs || PING_MS);
  link.pingTimer.unref();
  return { ok: true };
}

/* ---------- the dialogs this process shows ---------- */
const hidden = name => (!app.isPackaged && typeof process.env[name] === 'string' ? process.env[name] : ''); // (scripts/electron-tak-smoke.js)

async function openFile(win, filters) {
  const r = await theDialog().showOpenDialog(win || null, { title: 'GenGIS: TAK', filters, properties: ['openFile'] });
  if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return null;
  return r.filePaths[0];
}
// One dialog per window at a time: a page that asks again while one is open is answered as if it had been
// canceled, rather than putting a second window in front of the user.
const asking = new Set();
async function oneAtATime(id, fn) {
  if (asking.has(id)) return { canceled: true };
  asking.add(id);
  try { return await fn(); } finally { asking.delete(id); }
}
// A file too big to be any of these, and one that cannot be read at all, are two different things.
function readSmall(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { error: 'bad_file' };
    if (st.size > max) return { error: 'too_large' };
    return { buf: fs.readFileSync(file) };
  } catch (e) { return { error: 'bad_file' }; }
}

async function importPackage(win, id) {
  const era = forgotten; // (the dialog is a wait too: a Forget while it is open counts)
  const hook = hidden('GENGIS_TAK_TEST_PACKAGE');
  const file = hook || await oneAtATime(id, () => openFile(win, [{ name: 'Connection package', extensions: ['zip'] }]));
  if (!file || typeof file !== 'string') return { canceled: true };
  const got = readSmall(file, PKG_TOTAL);
  if (got.error) return { error: got.error };
  return readPackage(got.buf, era);
}

async function pickCert(win, id, kind) {
  const era = forgotten; // (the dialog is a wait too: a Forget while it is open counts)
  const file = await oneAtATime(id, () => openFile(win, [{ name: 'Certificate', extensions: ['p12', 'pfx', 'pem', 'crt', 'cer'] }]));
  if (!file || typeof file !== 'string') return { canceled: true };
  const got = readSmall(file, MAX_CERT_FILE);
  if (got.error) return { error: got.error };
  for (const pw of TRY_PASSWORDS) {
    const r = await useFile(kind, got.buf, pw, era);
    if (r.canceled) return { canceled: true }; // Forget, while this was being read
    if (r.ok) { pending.delete(id); return { ok: true, state: state() }; }
    if (r.error !== 'bad_password') return { error: r.error };
  }
  // Forget, while the passwords were being tried: the file is no longer wanted, and nothing of it is held on.
  if (era !== forgotten) return { canceled: true };
  hold(id, kind, got.buf); // the bytes wait five minutes for the password; the path is already forgotten
  return { needPassword: true };
}

async function unlockCert(id, kind, password) {
  const held = pending.get(id);
  // 'gone': there is nothing to unlock any more - the five minutes ran out, too many passwords were tried, the
  // certificates were forgotten, or no file was ever picked. ('expired' means a certificate past its date.)
  if (!held || held.kind !== kind) return { error: 'gone' };
  // The try is counted and the door shut before the first await: a hundred calls at once must not each find
  // four tries left and work through the passwords side by side.
  if (held.busy) return { error: 'busy' };
  if (++held.tries > MAX_TRIES) { pending.delete(id); return { error: 'gone' }; }
  held.busy = true;
  const era = forgotten;
  let r;
  try { r = await useFile(kind, held.buf, password, era); } finally { held.busy = false; }
  // Only this file is let go: by now the window may be holding another one, picked while this was being read.
  const drop = () => { if (pending.get(id) === held) pending.delete(id); };
  if (r.canceled) { drop(); return { canceled: true }; }
  if (r.ok) { drop(); return { ok: true, state: state() }; }
  // Guessing is not what this is for: after a few wrong passwords the file is let go and has to be picked again.
  if (r.error === 'bad_password' && held.tries >= MAX_TRIES) { drop(); return { error: 'gone' }; }
  return { error: r.error };
}

// The fingerprint step: the server's certificate is shown by this process, never by the page, and only the one
// seen at the last refused handshake for that address.
async function confirmPin(win, id, host, port) {
  const seen = refused.get(pinKey(host, port));
  if (!seen) return { error: 'nothing_to_confirm' };
  const peer = seen.peer;
  const expect = hidden('GENGIS_TAK_TEST_PIN');
  if (expect) {
    if (expect !== peer.fingerprint) return { canceled: true };
    keepPin(host, port, peer.fingerprint);
    refused.delete(pinKey(host, port));
    return { ok: true };
  }
  const changed = seen.why === 'PIN_CHANGED';
  const era = forgotten;
  const r = await oneAtATime(id, () => theDialog().showMessageBox(win || null, {
    type: 'warning',
    title: 'TAK server certificate',
    message: changed ? 'This server\'s certificate is not the one you trusted before.' : 'This server\'s certificate is for another name.',
    detail: 'Server: ' + host + ':' + port + '\nCertificate: ' + peer.subject + '\nSHA-256: ' + peer.fingerprint
      + (changed ? '\nBefore: ' + seen.before + '\n\nTrust it only if your TAK administrator tells you it was replaced.'
        : '\n\nTrust it only if this matches what your TAK administrator gives you.'),
    buttons: ['Trust this server', 'Cancel'],
    defaultId: 1, cancelId: 1, noLink: true
  }));
  if (!r || r.response !== 0) return { canceled: true };
  if (era !== forgotten) return { error: 'nothing_to_confirm' }; // Forget happened while the dialog was open
  keepPin(host, port, peer.fingerprint);
  refused.delete(pinKey(host, port)); // it is the pin now; there is nothing left to confirm
  return { ok: true };
}

/* ---------- the page's door ---------- */
// A page that is gone (reloaded, navigated away, closed) leaves nothing of its own behind.
function forgetWindow(wc, gone) {
  pending.delete(wc.id);
  attempts.delete(wc.id);
  // The dialog this window has open belongs to the window, not to the page: a page that reloads itself must not
  // be able to put a second one in front of the user. It is let go when the dialog closes, or with the window.
  if (gone) asking.delete(wc.id);
  close(wc.id);
}
function validate(o) {
  if (!o || typeof o !== 'object') return 'bad_request';
  const { token, host, port } = o;
  if (!Number.isSafeInteger(token) || token < 1) return 'bad_request';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'bad_request';
  // An address or a name, nothing else: no zone id (what it means depends on the system), no port in the host,
  // no square brackets, no scheme.
  if (typeof host !== 'string' || !host || host.includes('%') || !(net.isIP(host) || HOSTNAME.test(host))) return 'bad_request';
  return null;
}
const okKind = v => v === 'client' || v === 'ca';
const okPassword = v => typeof v === 'string' && v.length <= 256;

function register() {
  const guard = (channel, fn) => ipcMain.handle(channel, async (e, ...args) => {
    if (!files.trusted(e)) throw new Error('not allowed from this page');
    const wc = e.sender;
    if (!watched.has(wc)) {
      watched.add(wc);
      wc.on('did-start-navigation', d => { if (d.isMainFrame && !d.isSameDocument) forgetWindow(wc); }); // a reload too
      wc.once('destroyed', () => forgetWindow(wc, true));
    }
    try { return await fn(wc, ...args); } catch (err) { return { error: 'failed' }; } // no message ever crosses
  });
  const windowOf = wc => BrowserWindow.fromWebContents(wc) || null;

  guard('tak:state', () => state());
  guard('tak:import', async wc => importPackage(windowOf(wc), wc.id));
  guard('tak:pick-cert', async (wc, o) => {
    if (!o || !okKind(o.kind)) return { error: 'bad_request' };
    return pickCert(windowOf(wc), wc.id, o.kind);
  });
  guard('tak:unlock-cert', async (wc, o) => {
    if (!o || !okKind(o.kind) || !okPassword(o.password)) return { error: 'bad_request' };
    return unlockCert(wc.id, o.kind, o.password);
  });
  guard('tak:forget', () => forget());
  guard('tak:connect', (wc, o) => {
    const bad = validate(o);
    if (bad) return { error: bad };
    try { return open(wc, o); } catch (err) { close(wc.id); return { error: 'failed' }; }
  });
  guard('tak:disconnect', (wc, token) => {
    const link = links.get(wc.id);
    // The page's own token, or a later one: when a connect was refused here (the limit), the page holds a token
    // the link never got, and asking to disconnect with it still has to close what is open. An older token is
    // one the page has already moved past, and closes nothing.
    if (link && Number.isSafeInteger(token) && token >= link.token) { link.quiet = true; close(wc.id, link); }
    return { ok: true };
  });
  guard('tak:confirm-pin', (wc, o) => {
    const bad = validate(Object.assign({ token: 1 }, o));
    if (bad) return { error: bad };
    return confirmPin(windowOf(wc), wc.id, o.host, o.port);
  });
  guard('tak:send', (wc, o) => {
    if (!o || !Number.isSafeInteger(o.token)) return { error: 'bad_request' };
    return send(wc.id, o.token, o.wire);
  });
  guard('tak:ping', (wc, o) => {
    if (!o || !Number.isSafeInteger(o.token) || typeof o.on !== 'boolean') return { error: 'bad_request' };
    return ping(wc.id, o.token, o.on);
  });
}

// (tests: stand-ins for the store file, the system's encryption, TLS, the dialogs and the clock)
const _test = {
  set: o => { env = Object.assign({}, env, o); },
  reset: () => { memory.client = null; pending.clear(); refused.clear(); attempts.clear(); asking.clear(); links.forEach((l, id) => { l.quiet = true; close(id, l); }); },
  state, credentials, keepClient, keepCa, keepPin, forget, readCertFile, readPackage, prefEntries, zipEntries,
  eventXml, pingXml, detailXml, frame, framing, deliver, flushTo, closeCode, validate, links, refused, pending, attempts, summary,
  LIMITS: { MAX_EVENT, MAX_PENDING_BYTES, MAX_PENDING_EVENTS, MAX_SEND, RATE, BURST, BATCH_MS, MAX_NESTED }
};
module.exports = { register, _test };
