'use strict';
/* Throwaway certificates for the TAK tests. Node cannot issue a certificate, so this writes X.509 v3 itself over
 * key pairs made at test time (EC P-256, crypto.sign): a root, an optional intermediate, a server certificate with
 * the names the test chooses, a client certificate, and expired ones. It also writes .p12 files both ways - modern
 * (PBES2, AES-256-CBC, PBKDF2-SHA256) and the legacy kind TAK Server's makeCert.sh produces (certificates in
 * RC2-40, the key in 3DES, a SHA-1 MAC), the latter through electron/p12.js's own primitives - and stored-only
 * zips for the connection-package tests. Nothing here is committed and nothing is written to disk. */
const crypto = require('crypto');
const p12lib = require('../../electron/p12');

/* ---------- DER ---------- */
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const out = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) out.unshift(v & 255);
  return Buffer.from([0x80 | out.length].concat(out));
}
const tag = (t, body) => Buffer.concat([Buffer.from([t]), len(body.length), body]);
const seq = (...parts) => tag(0x30, Buffer.concat(parts));
const set = (...parts) => tag(0x31, Buffer.concat(parts));
const octet = b => tag(0x04, Buffer.isBuffer(b) ? b : Buffer.from(b));
const bool = v => tag(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = s => tag(0x0c, Buffer.from(String(s), 'utf8'));
const ia5 = s => tag(0x16, Buffer.from(String(s), 'ascii'));
const bitstr = b => tag(0x03, Buffer.concat([Buffer.from([0]), b]));
const ctx = (n, parts) => tag(0xa0 | n, Buffer.concat(parts));
const nul = () => Buffer.from([0x05, 0x00]);
function int(v) {
  if (Buffer.isBuffer(v)) return tag(0x02, v[0] & 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v);
  const out = [];
  let n = v;
  do { out.unshift(n & 255); n = Math.floor(n / 256); } while (n > 0);
  if (out[0] & 0x80) out.unshift(0);
  return tag(0x02, Buffer.from(out));
}
function oid(dotted) {
  const p = dotted.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  p.slice(2).forEach(v => {
    const b = [v & 0x7f];
    for (let x = Math.floor(v / 128); x > 0; x = Math.floor(x / 128)) b.unshift((x & 0x7f) | 0x80);
    out.push(...b);
  });
  return tag(0x06, Buffer.from(out));
}
const utcTime = d => {
  const p = n => String(n).padStart(2, '0');
  return tag(0x17, Buffer.from(String(d.getUTCFullYear() % 100).padStart(2, '0') + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z', 'ascii'));
};
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const name = cn => seq(set(seq(oid('2.5.4.3'), utf8(cn))));
const pemOf = (der, kind) => '-----BEGIN ' + kind + '-----\n' + der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '') + '\n-----END ' + kind + '-----\n';
const derOf = text => Buffer.from(String(text).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
const fingerprint = der => crypto.createHash('sha256').update(der).digest('hex').toUpperCase().replace(/(..)(?=.)/g, '$1:');

/* ---------- certificates ---------- */
let serial = Date.now() % 1000000;

// One certificate: { cn, san: ['takserver', '127.0.0.1'], ca: an issuer from here (self-signed when left out),
// isCa, from, to }.
function issue(o) {
  const opts = o || {};
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const from = opts.from || new Date(Date.now() - 3600e3);
  const to = opts.to || new Date(Date.now() + 2 * 24 * 3600e3);
  const issuer = opts.ca || null;
  const exts = [];
  if (opts.isCa) exts.push(seq(oid('2.5.29.19'), bool(true), octet(seq(bool(true)))));
  else exts.push(seq(oid('2.5.29.19'), octet(seq())));
  if (opts.san && opts.san.length) {
    exts.push(seq(oid('2.5.29.17'), octet(seq(...opts.san.map(v => (
      /^\d{1,3}(\.\d{1,3}){3}$/.test(v) ? tag(0x87, Buffer.from(v.split('.').map(Number)))
        : tag(0x82, Buffer.from(v, 'ascii'))
    ))))));
  }
  // What the certificate may be used for: both by default, one of them where a test wants a certificate that
  // cannot stand in for the other (a client certificate offered as a server's, for instance).
  const EKU = { server: '1.3.6.1.5.5.7.3.1', client: '1.3.6.1.5.5.7.3.2' };
  exts.push(seq(oid('2.5.29.37'), octet(seq(...(opts.eku || ['server', 'client']).map(k => oid(EKU[k]))))));
  const tbs = seq(
    ctx(0, [int(2)]),
    int(++serial),
    ECDSA_SHA256,
    name(issuer ? issuer.cn : opts.cn),
    seq(utcTime(from), utcTime(to)),
    name(opts.cn),
    pair.publicKey.export({ format: 'der', type: 'spki' }),
    ctx(3, [seq(...exts)])
  );
  const signer = issuer ? issuer.key : pair.privateKey;
  const certDer = seq(tbs, ECDSA_SHA256, bitstr(crypto.sign('sha256', tbs, signer)));
  return {
    cn: opts.cn, key: pair.privateKey, keyDer: pair.privateKey.export({ format: 'der', type: 'pkcs8' }),
    keyPem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    certDer, certPem: pemOf(certDer, 'CERTIFICATE'), fingerprint: fingerprint(certDer)
  };
}

// A whole little PKI, as an administrator would hand it over: a root (with an intermediate when asked for), a
// server certificate for the names given, and a client certificate.
function pki(o) {
  const opts = o || {};
  const root = issue({ cn: opts.rootCn || 'GenGIS Test Root CA', isCa: true });
  const issuer = opts.intermediate ? issue({ cn: 'GenGIS Test Issuing CA', isCa: true, ca: root }) : root;
  const past = { from: new Date(Date.now() - 40 * 24 * 3600e3), to: new Date(Date.now() - 24 * 3600e3) };
  const server = issue(Object.assign({ cn: opts.serverCn || 'takserver', san: opts.san || [], ca: issuer }, opts.expiredServer ? past : {}));
  const client = issue(Object.assign({ cn: opts.clientCn || 'user1', ca: issuer }, opts.expiredClient ? past : {}));
  // The truststore reaches the root, as makeCert.sh's does: the intermediate with its parent appended.
  const caPem = opts.intermediate ? issuer.certPem + root.certPem : root.certPem;
  return { root, issuer, server, client, caPem, caDer: issuer.certDer, serverChain: opts.intermediate ? [server.certDer, issuer.certDer] : [server.certDer] };
}

/* ---------- .p12 ---------- */
const DATA = '1.2.840.113549.1.7.1', ENCRYPTED = '1.2.840.113549.1.7.6';
const SHROUDED = '1.2.840.113549.1.12.10.1.2', CERT_BAG = '1.2.840.113549.1.12.10.1.3', X509 = '1.2.840.113549.1.9.22.1';
const MAC_ALG = {
  sha1: seq(oid('1.3.14.3.2.26'), nul()), sha256: seq(oid('2.16.840.1.101.3.4.2.1'), nul()),
  sha384: seq(oid('2.16.840.1.101.3.4.2.2'), nul()), sha512: seq(oid('2.16.840.1.101.3.4.2.3'), nul())
};

const certBag = der => seq(oid(CERT_BAG), ctx(0, [seq(oid(X509), ctx(0, [octet(der)]))]));

// The legacy scheme: pbeWithSHAAnd40BitRC2-CBC for certificates, pbeWithSHAAnd3-KeyTripleDES-CBC for the key.
async function legacyEncrypt(which, plain, pw, salt, iter) {
  const T = p12lib._test;
  const rc2 = which === 'rc2';
  const key = await T.kdf('sha1', T.bmp(pw), salt, iter, 1, rc2 ? 5 : 24, { until: Date.now() + 10000 });
  const iv = await T.kdf('sha1', T.bmp(pw), salt, iter, 2, 8, { until: Date.now() + 10000 });
  let out;
  if (rc2) out = T.rc2Cbc(key, 40, iv, T.pad(plain), false);
  else {
    const c = crypto.createCipheriv('des-ede3-cbc', key, iv);
    out = Buffer.concat([c.update(plain), c.final()]);
  }
  return { algo: seq(oid(rc2 ? '1.2.840.113549.1.12.1.6' : '1.2.840.113549.1.12.1.3'), seq(octet(salt), int(iter))), out };
}
// PBES2 with PBKDF2-SHA256 and AES-256-CBC, as a current OpenSSL writes it.
function modernEncrypt(plain, pw, salt, iter) {
  const key = crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), salt, iter, 32, 'sha256');
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  const out = Buffer.concat([c.update(plain), c.final()]);
  const algo = seq(oid('1.2.840.113549.1.5.13'), seq(
    seq(oid('1.2.840.113549.1.5.12'), seq(octet(salt), int(iter), seq(oid('1.2.840.113549.2.9'), nul()))),
    seq(oid('2.16.840.1.101.3.4.1.42'), octet(iv))
  ));
  return { algo, out };
}

// A .p12 holding `certs` (DER) and, unless nokeys, `key` (PKCS#8 DER). legacy: the kind makeCert.sh writes.
async function p12(o) {
  const opts = o || {};
  const pw = String(opts.password == null ? 'atakatak' : opts.password);
  const iter = opts.iterations || 2048;
  const salt = () => crypto.randomBytes(8);
  const certs = (opts.certs || []).map(certBag);
  const enc = opts.legacy
    ? await legacyEncrypt('rc2', seq(...certs), pw, salt(), iter)
    : modernEncrypt(seq(...certs), pw, salt(), iter);
  const safes = [seq(oid(ENCRYPTED), ctx(0, [seq(int(0), seq(oid(DATA), enc.algo, tag(0x80, enc.out)))]))];
  if (!opts.nokeys && opts.key) {
    const shroud = opts.legacy
      ? await legacyEncrypt('3des', opts.key, pw, salt(), iter)
      : modernEncrypt(opts.key, pw, salt(), iter);
    const bag = seq(oid(SHROUDED), ctx(0, [seq(shroud.algo, octet(shroud.out))]));
    safes.push(seq(oid(DATA), ctx(0, [octet(seq(bag))])));
  }
  const authSafe = seq(...safes);
  const macSalt = salt();
  const hash = opts.mac || (opts.legacy ? 'sha1' : 'sha256');
  const macKey = await p12lib._test.kdf(hash, p12lib._test.bmp(pw), macSalt, iter, 3, p12lib._test.HASHES[hash].u, { until: Date.now() + 10000 });
  const mac = crypto.createHmac(hash, macKey).update(authSafe).digest();
  return seq(
    int(3),
    seq(oid(DATA), ctx(0, [octet(authSafe)])),
    seq(seq(MAC_ALG[hash], octet(mac)), octet(macSalt), int(iter))
  );
}

/* ---------- a stored-only zip, for the connection packages ---------- */
function zip(entries) {
  const table = [];
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[i] = c >>> 0; }
  const crc32 = buf => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const locals = [], central = [];
  let at = 0;
  entries.forEach(e => {
    const nameBuf = Buffer.from(e.name, 'utf8'), data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(at, 42);
    central.push(cen, nameBuf);
    at += head.length + nameBuf.length + data.length;
  });
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([Buffer.concat(locals), dir, end]);
}

module.exports = { issue, pki, p12, zip, pemOf, derOf, fingerprint, der: { seq, set, int, oid, octet, tag, ctx, utf8, ia5, bitstr, bool, nul, utcTime } };
