/* GenGIS desktop app - the live link to a TAK server's TLS input, port 8089 (js/tak.js). A web page cannot open a
 * TLS socket, and must never hold the client certificate, so everything to do with certificates happens here: the
 * files are picked in a dialog this process opens, read by electron/p12.js, and kept encrypted by the operating
 * system (safeStorage) in tak.json; where that is not available they stay in memory for the session. The page only
 * ever sees a summary (subject, issuer, expiry, SHA-256 fingerprint), never a path, a password, a key or a raw
 * error message.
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
const MAX_DETAIL_NODES = 3000, MAX_DETAIL_DEPTH = 8, MAX_VALUE = 4096;
const MAX_NESTED = 64;           // events inside events: beyond this the stream is nonsense and is resynchronized
const NAME_OK = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const PKG_ENTRIES = 64, PKG_ENTRY = 1 << 20, PKG_TOTAL = 4 << 20; // a connection package
const MAX_CERT_FILE = 1 << 20;
const HOLD_MS = 5 * 60 * 1000;   // how long the bytes of a file that needs a password stay in memory
const PING_MS = 30000;
const UNKNOWN = 9999999;         // what CoT writes for an unknown height or error (point.xsd)

// The types the page may send. Anything else (protocol negotiation, chat, file transfer) is refused here.
const TYPE_OK = [/^a-[a-z.]-[A-Za-z0-9-]{1,60}$/, /^b-m-[pr](-[A-Za-z0-9]+){0,5}$/, /^u-d-[a-z]+(-[a-z]+){0,2}$/, /^u-rb-a$/, /^t-x-d-d$/];
const HOW_OK = /^[a-z](-[a-z]){0,5}$/;

// Why a link closed. The raw code never reaches the page: unknown ones are FAILED.
const CLOSE_CODE = {
  ECONNREFUSED: 'REFUSED', ENOTFOUND: 'NOT_FOUND', EAI_AGAIN: 'NOT_FOUND', ETIMEDOUT: 'TIMEOUT', TIMEOUT: 'TIMEOUT',
  EHOSTUNREACH: 'UNREACHABLE', ENETUNREACH: 'UNREACHABLE', EHOSTDOWN: 'UNREACHABLE', ENETDOWN: 'UNREACHABLE',
  ECONNRESET: 'RESET', EPIPE: 'RESET', ECONNABORTED: 'RESET',
  UNABLE_TO_GET_ISSUER_CERT: 'UNTRUSTED', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'UNTRUSTED', SELF_SIGNED_CERT_IN_CHAIN: 'UNTRUSTED',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'UNTRUSTED', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'UNTRUSTED', CERT_UNTRUSTED: 'UNTRUSTED',
  UNABLE_TO_GET_CRL: 'UNTRUSTED', INVALID_CA: 'UNTRUSTED',
  CERT_SIGNATURE_FAILURE: 'UNTRUSTED', CERT_REJECTED: 'UNTRUSTED', CERT_REVOKED: 'UNTRUSTED', CERT_CHAIN_TOO_LONG: 'UNTRUSTED',
  CERT_HAS_EXPIRED: 'SERVER_CERT_EXPIRED', CERT_NOT_YET_VALID: 'SERVER_CERT_EXPIRED',
  ERR_TLS_CERT_ALTNAME_INVALID: 'NAME_MISMATCH'
};
function closeCode(code) {
  const c = String(code || '');
  if (CLOSE_CODE[c]) return CLOSE_CODE[c];
  if (/ALERT_(UNKNOWN_CA|BAD_CERTIFICATE|CERTIFICATE_(REQUIRED|UNKNOWN|EXPIRED|REVOKED)|DECRYPT_ERROR|HANDSHAKE_FAILURE)/.test(c)) return 'CLIENT_REJECTED';
  if (/WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|UNEXPECTED_MESSAGE|HTTP_REQUEST|UNSUPPORTED_PROTOCOL|EPROTO/.test(c)) return 'NOT_TLS';
  if (/CERT|SIGNATURE|ISSUER|SUBTREE|KEYUSAGE|PURPOSE/.test(c)) return 'UNTRUSTED'; // anything else the chain check says
  return 'FAILED';
}

/* ---------- what is stored ---------- */
// Stand-ins for the tests (electron/cloudauth.js does the same).
let env = { file: null, encryption: null, tls: null, dialog: null, now: () => Date.now() };
const memory = { client: null }; // { certPem, keyPem } where the system offers no encryption: this session only
const storeFile = () => env.file || path.join(app.getPath('userData'), 'tak.json');
const canEncrypt = () => { try { return env.encryption ? env.encryption.isEncryptionAvailable() : safeStorage.isEncryptionAvailable(); } catch (e) { return false; } };
const enc = s => (env.encryption || safeStorage).encryptString(s).toString('base64');
const dec = s => (env.encryption || safeStorage).decryptString(Buffer.from(s, 'base64'));
const theDialog = () => env.dialog || dialog;
const theTls = () => env.tls || tls;
const now = () => env.now();
function readStore() { try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')) || {}; } catch (e) { return {}; } }
function writeStore(st) {
  // inPlace: a file that cannot be renamed over is written over rather than the certificate lost; an unreadable
  // one reads as nothing stored, which only means importing it again.
  files.writeAtomic(storeFile(), JSON.stringify(st, null, 1), { inPlace: true });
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

function state() {
  const st = readStore();
  const client = memory.client || st.client || null;
  return {
    client: (client && client.summary) || null,
    ca: (st.ca && Array.isArray(st.ca.summaries) ? st.ca.summaries : []).slice(0, 16),
    kept: !!(st.client && st.client.enc),
    canEncrypt: canEncrypt()
  };
}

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
  return { ca: { pem: certs.map(PEM_LINES).join(''), summaries: good.slice(0, 16).map(summary) } };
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
const pending = new Map(); // webContents id -> { kind, buf, at } : bytes of a file that needs a password

function hold(id, kind, buf) {
  pending.set(id, { kind, buf, at: now() });
  setTimeout(() => { const p = pending.get(id); if (p && now() - p.at >= HOLD_MS - 1) pending.delete(id); }, HOLD_MS).unref();
}

async function useFile(kind, buf, password) {
  const r = await readCertFile(buf, password);
  if (r.error) return r;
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
    at = tagEnd + 1;
    const key = /\bkey="([^"]{1,64})"/.exec(src.slice(open, tagEnd));
    const close = src.indexOf('</entry>', at);
    if (!key) continue;
    const value = close < 0 || close - at > 1024 ? '' : src.slice(at, close);
    if (!out.has(key[1])) out.set(key[1], unescapeXml(value).trim());
    if (close >= 0) at = close + 8;
  }
  return out;
}
const baseName = p => String(p || '').split(/[\\/]/).pop().toLowerCase();

// config.pref plus the two .p12 files it names. Stream 0 only: the others are another server's.
async function readPackage(buf) {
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
  const caRead = await readCertFile(caBuf, value('caPassword0') || 'atakatak');
  if (caRead.error) return { error: caRead.error };
  const clientRead = await readCertFile(clientBuf, value('clientPassword0') || 'atakatak');
  if (clientRead.error) return { error: clientRead.error };
  const ca = readyCa(caRead.certs);
  if (ca.error) return { error: ca.error };
  const client = readyClient(clientRead.certs, clientRead.key);
  if (client.error) return { error: client.error };
  keep({ ca: ca.ca, client: client.client });
  return { ok: true, host, port, name: (value('description0') || host).slice(0, 64), state: state() };
}

/* ---------- the link ---------- */
const links = new Map();       // webContents id -> the open link
const watched = new WeakSet(); // windows whose reload and close end their link
const refused = new Map();     // 'host:port' -> the peer seen at the last refused handshake (for confirmPin)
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
  const quiet = links.get(wc.id);
  if (quiet) { quiet.quiet = true; close(wc.id, quiet); } // one link per window, and no status event for the old one
  const link = {
    token, sender: wc, host, port, sock: null, closed: false, open: false,
    buf: Buffer.alloc(0), pos: 0, start: -1, depth: 0, skipping: false,
    pending: [], bytes: 0, dropped: 0, flushTimer: null, pingTimer: null, timer: null,
    peer: null, why: '', pinned: false, bucket: BURST, filled: now()
  };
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
    // What confirmPin shows, kept in memory only: the certificate the server sent at this refused handshake.
    if (peer) refused.set(pinKey(host, port), { peer, why, before: pin });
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
  if (!link.pending.length && !link.dropped) return;
  const events = link.pending.map(b => decoder.decode(b));
  const dropped = link.dropped;
  link.pending = []; link.bytes = 0; link.dropped = 0;
  if (!link.sender.isDestroyed()) link.sender.send('tak:events', link.token, events, dropped);
}
function deliver(link, bytes) {
  link.pending.push(bytes);
  link.bytes += bytes.length;
  while (link.pending.length > MAX_PENDING_EVENTS || (link.bytes > MAX_PENDING_BYTES && link.pending.length > 1)) {
    link.bytes -= link.pending.shift().length;
    link.dropped++;
  }
  if (!link.flushTimer) { link.flushTimer = setTimeout(() => flushTo(link), BATCH_MS); link.flushTimer.unref(); }
}

const OPEN_TAG = Buffer.from('<event'), CLOSE_TAG = Buffer.from('</event>');
const AFTER_TAG = new Set([0x20, 0x09, 0x0d, 0x0a, 0x3e, 0x2f]); // space, tab, CR, LF, '>', '/'

// The stream is framed on bytes, never on decoded text: a multi-byte character split across two reads must not
// break an event, and an event nested in another one (telestration) must not end the outer one. Whatever lies
// between events (the XML declaration, whitespace) is thrown away.
function frame(link, chunk) {
  link.buf = link.buf.length ? Buffer.concat([link.buf, chunk]) : chunk;
  for (;;) {
    if (link.depth === 0 && !link.skipping) {
      const i = find(link.buf, OPEN_TAG, link.pos);
      if (i < 0) { trim(link, Math.max(0, link.buf.length - OPEN_TAG.length)); link.pos = 0; return; }
      link.start = i; link.depth = 1; link.pos = i + OPEN_TAG.length;
      trim(link, i); // nothing before an event is kept
      continue;
    }
    const o = find(link.buf, OPEN_TAG, link.pos), c = link.buf.indexOf(CLOSE_TAG, link.pos);
    if (c < 0 && o < 0) {
      const keep = CLOSE_TAG.length - 1; // enough for a tag split across two reads
      if (link.skipping || link.buf.length - link.start > MAX_EVENT) { link.skipping = true; trim(link, Math.max(0, link.buf.length - keep)); }
      // Never backwards: a tag already counted must not be counted again with the next read, and no tag can
      // start before this point and end after it (both are shorter than what is kept).
      link.pos = Math.max(link.pos, link.buf.length - keep);
      return;
    }
    if (o >= 0 && (c < 0 || o < c)) {
      link.depth++;
      link.pos = o + OPEN_TAG.length;
      if (link.depth > MAX_NESTED) { // nothing real nests that deep: start again at the next event
        link.dropped++; link.depth = 0; link.skipping = false; link.start = -1;
        link.buf = Buffer.alloc(0); link.pos = 0;
        return;
      }
      continue;
    }
    link.depth--;
    link.pos = c + CLOSE_TAG.length;
    if (link.depth > 0) continue;
    if (link.skipping) { link.dropped++; link.skipping = false; }
    else if (link.pos - link.start > MAX_EVENT) link.dropped++;
    else deliver(link, Buffer.from(link.buf.subarray(link.start, link.pos)));
    trim(link, link.pos);
    link.start = -1;
  }
}
// '<event' only where a tag ends after it ('<eventual' is text). While the byte that decides has not arrived, it
// is not a match yet: those few bytes stay in the buffer and are looked at again with the next read.
function find(buf, tag, from) {
  for (let i = Math.max(0, from); i >= 0 && i <= buf.length - tag.length;) {
    const at = buf.indexOf(tag, i);
    if (at < 0 || at + tag.length >= buf.length) return -1;
    if (AFTER_TAG.has(buf[at + tag.length])) return at;
    i = at + 1;
  }
  return -1;
}
function trim(link, upto) {
  if (upto <= 0) return;
  link.buf = Buffer.from(link.buf.subarray(upto));
  link.pos = Math.max(0, link.pos - upto);
  if (link.start >= 0) link.start = Math.max(0, link.start - upto);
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
const limit = v => Math.max(-UNKNOWN, Math.min(UNKNOWN, v));
const stamp = t => new Date(t).toISOString();

// The detail the page hands over, written node by node. Building stops as soon as it is past what may be sent:
// a hostile page cannot make this process put together a hundred megabytes before the size is looked at.
function detailXml(nodes) {
  let count = 0, size = 0;
  const one = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > MAX_DETAIL_DEPTH || ++count > MAX_DETAIL_NODES || size > MAX_SEND) return '';
    const name = String(node.name || '');
    if (!NAME_OK.test(name)) return '';
    const attrs = node.attrs && typeof node.attrs === 'object' ? node.attrs : {};
    let out = '<' + name;
    Object.keys(attrs).slice(0, 40).forEach(k => {
      if (!NAME_OK.test(k)) return;
      const v = attrs[k];
      if (v == null || typeof v === 'object') return;
      out += ' ' + k + '="' + esc(String(v).slice(0, MAX_VALUE)) + '"';
    });
    const kids = Array.isArray(node.kids) ? node.kids : [];
    const text = node.text == null ? '' : esc(String(node.text).slice(0, MAX_VALUE));
    size += out.length + text.length;
    const inner = size > MAX_SEND ? '' : kids.map(k => one(k, depth + 1)).join('');
    if (!inner && !text) return out + '/>';
    return out + '>' + text + inner + '</' + name + '>';
  };
  const out = [];
  (Array.isArray(nodes) ? nodes : []).forEach(n => { if (size <= MAX_SEND) out.push(one(n, 1)); });
  return out.join('');
}

// A Wire from the page (js/cot.js) checked value by value, then written here: the page never hands over XML.
function eventXml(w, at) {
  if (!w || typeof w !== 'object') return { error: 'bad_event' };
  // The uid is checked after the characters XML cannot carry are dropped: what is left has to be a uid, so a
  // string of nothing but those characters is refused rather than sent as uid="".
  const uid = clean(typeof w.uid === 'string' ? w.uid : '');
  if (!uid || uid.length > 128 || /[\0-\x1F\x7F]/.test(uid)) return { error: 'bad_event' };
  const type = typeof w.type === 'string' ? w.type : '';
  if (!type || type.length > 64 || !TYPE_OK.some(re => re.test(type))) return { error: 'bad_event' };
  const how = typeof w.how === 'string' && HOW_OK.test(w.how) ? w.how : 'h-g-i-g-o';
  const stale = w.staleS;
  if (!Number.isInteger(stale) || stale < 5 || stale > 2592000) return { error: 'bad_event' };
  const lat = num(w.lat, null), lon = num(w.lon, null);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { error: 'bad_event' };
  // Heights and errors: unknown is 9999999 in CoT, and nothing bigger than that is written
  const hae = limit(num(w.hae, UNKNOWN)), ce = Math.max(0, limit(num(w.ce, UNKNOWN))), le = Math.max(0, limit(num(w.le, UNKNOWN)));
  const detail = detailXml(w.detail);
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<event version="2.0" uid="' + esc(uid) + '" type="' + esc(type) + '" how="' + esc(how) + '"'
    + ' time="' + stamp(at) + '" start="' + stamp(at) + '" stale="' + stamp(at + stale * 1000) + '">'
    + '<point lat="' + lat.toFixed(7) + '" lon="' + lon.toFixed(7) + '" hae="' + hae.toFixed(1) + '" ce="' + ce.toFixed(1) + '" le="' + le.toFixed(1) + '"/>'
    + '<detail>' + detail + '</detail></event>\n';
  if (Buffer.byteLength(xml) > MAX_SEND) return { error: 'too_large' };
  return { xml };
}

function send(id, token, wire) {
  const link = links.get(id);
  if (!link || link.token !== token || !link.open || link.closed) return { error: 'closed' };
  const t = now();
  link.bucket = Math.min(BURST, link.bucket + ((t - link.filled) / 1000) * RATE);
  link.filled = t;
  if (link.bucket < 1) return { error: 'rate' };
  if (link.sock.writableLength > MAX_BACKLOG) return { error: 'busy' };
  const out = eventXml(wire, t);
  if (out.error) return { error: out.error };
  link.bucket -= 1;
  try { link.sock.write(out.xml); } catch (e) { return { error: 'closed' }; }
  return { ok: true };
}

// The keepalive ping: a message, so it is off until the user switches it on. It carries no position.
function ping(id, token, on) {
  const link = links.get(id);
  if (!link || link.token !== token) return { error: 'closed' };
  clearInterval(link.pingTimer);
  link.pingTimer = null;
  if (!on) return { ok: true };
  if (!link.pingUid) link.pingUid = crypto.randomBytes(8).toString('hex') + '-ping';
  const beat = () => {
    if (link.closed || !link.open) return;
    const out = eventXml({ uid: link.pingUid, type: 't-x-c-t', how: 'h-g-i-g-o', staleS: 60, lat: 0, lon: 0, hae: null, ce: null, le: null, detail: [] }, now());
    if (out.xml) { try { link.sock.write(out.xml); } catch (e) { /* the close event follows */ } }
  };
  link.pingTimer = setInterval(beat, PING_MS);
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
function readSmall(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file);
  } catch (e) { return null; }
}

async function importPackage(win) {
  const file = hidden('GENGIS_TAK_TEST_PACKAGE') || await openFile(win, [{ name: 'Connection package', extensions: ['zip'] }]);
  if (!file) return { canceled: true };
  const buf = readSmall(file, PKG_TOTAL);
  if (!buf) return { error: 'too_large' };
  return readPackage(buf);
}

async function pickCert(win, id, kind) {
  const file = await openFile(win, [{ name: 'Certificate', extensions: ['p12', 'pfx', 'pem', 'crt', 'cer', 'key'] }]);
  if (!file) return { canceled: true };
  const buf = readSmall(file, MAX_CERT_FILE);
  if (!buf) return { error: 'too_large' };
  for (const pw of TRY_PASSWORDS) {
    const r = await useFile(kind, buf, pw);
    if (r.ok) { pending.delete(id); return { ok: true, state: state() }; }
    if (r.error !== 'bad_password') return { error: r.error };
  }
  hold(id, kind, buf); // the bytes wait five minutes for the password; the path is already forgotten
  return { needPassword: true };
}

async function unlockCert(id, kind, password) {
  const held = pending.get(id);
  if (!held || held.kind !== kind) return { error: 'bad_file' };
  const r = await useFile(kind, held.buf, password);
  if (r.error) return { error: r.error };
  pending.delete(id);
  return { ok: true, state: state() };
}

// The fingerprint step: the server's certificate is shown by this process, never by the page, and only the one
// seen at the last refused handshake for that address.
async function confirmPin(win, host, port) {
  const seen = refused.get(pinKey(host, port));
  if (!seen) return { error: 'nothing_to_confirm' };
  const peer = seen.peer;
  const expect = hidden('GENGIS_TAK_TEST_PIN');
  if (expect) {
    if (expect !== peer.fingerprint) return { canceled: true };
    keepPin(host, port, peer.fingerprint);
    return { ok: true };
  }
  const changed = seen.why === 'PIN_CHANGED';
  const era = forgotten;
  const r = await theDialog().showMessageBox(win || null, {
    type: 'warning',
    title: 'TAK server certificate',
    message: changed ? 'This server\'s certificate is not the one you trusted before.' : 'This server\'s certificate is for another name.',
    detail: 'Server: ' + host + ':' + port + '\nCertificate: ' + peer.subject + '\nSHA-256: ' + peer.fingerprint
      + (changed ? '\nBefore: ' + seen.before + '\n\nTrust it only if your TAK administrator tells you it was replaced.'
        : '\n\nTrust it only if this matches what your TAK administrator gives you.'),
    buttons: ['Trust this server', 'Cancel'],
    defaultId: 1, cancelId: 1, noLink: true
  });
  if (!r || r.response !== 0) return { canceled: true };
  if (era !== forgotten) return { error: 'nothing_to_confirm' }; // Forget happened while the dialog was open
  keepPin(host, port, peer.fingerprint);
  return { ok: true };
}

/* ---------- the page's door ---------- */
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
      wc.on('did-start-navigation', d => { if (d.isMainFrame && !d.isSameDocument) { pending.delete(wc.id); close(wc.id); } }); // a reload too
      wc.once('destroyed', () => { pending.delete(wc.id); close(wc.id); });
    }
    try { return await fn(wc, ...args); } catch (err) { return { error: 'failed' }; } // no message ever crosses
  });
  const windowOf = wc => BrowserWindow.fromWebContents(wc) || null;

  guard('tak:state', () => state());
  guard('tak:import', async wc => importPackage(windowOf(wc)));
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
    if (link && link.token === token) { link.quiet = true; close(wc.id, link); }
    return { ok: true };
  });
  guard('tak:confirm-pin', (wc, o) => {
    const bad = validate(Object.assign({ token: 1 }, o));
    if (bad) return { error: bad };
    return confirmPin(windowOf(wc), o.host, o.port);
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
  reset: () => { memory.client = null; pending.clear(); refused.clear(); links.forEach((l, id) => { l.quiet = true; close(id, l); }); },
  state, credentials, keepClient, keepCa, keepPin, forget, readCertFile, readPackage, prefEntries, zipEntries, eventXml, detailXml, frame, deliver, flushTo, closeCode, validate, links, refused, pending, summary,
  LIMITS: { MAX_EVENT, MAX_PENDING_BYTES, MAX_PENDING_EVENTS, MAX_SEND, RATE, BURST, BATCH_MS, MAX_NESTED }
};
module.exports = { register, _test };
