/* GenGIS desktop app - reading the certificate files a TAK server's administrator hands out (.p12, .pem), for the
 * TAK link (electron/tak.js). Electron's own PKCS#12 loader cannot be used for them: it refuses a truststore that
 * holds no private key (TAK's own truststores hold none), and the files TAK Server's makeCert.sh writes are
 * OpenSSL's "legacy" kind (certificates in RC2-40, the key in 3DES, a SHA-1 MAC), which no newer library reads.
 * So the certificates and the key are taken out here and handed to TLS as PEM; nothing depends on the shell's
 * loader any more.
 *
 * The file is the user's own, but it is read as hostile input: every length is checked against the buffer, nesting
 * is bounded, iteration counts are capped, and the work is sliced so that a file claiming a million rounds cannot
 * hold up the main process (the key derivations run with pauses, PBKDF2 on the thread pool). Read is async for
 * that reason. Errors carry a code only ('bad_password', 'bad_file', 'unsupported'): no path, password or key is
 * ever in a message. */
const crypto = require('crypto');

const MAX_FILE = 4 << 20;        // bytes; the picker's own limit is smaller (electron/tak.js)
const MAX_DEPTH = 16;            // nesting of the DER walker
const MAX_ITEMS = 2000;          // elements of one SEQUENCE OF
const MAX_CERTS = 64;
const MAX_PBKDF2 = 10000000;     // PBES2 rounds (on the thread pool: slow, never blocking)
const MAX_LEGACY = 200000;       // rounds of the PKCS#12 derivation, which runs here (OpenSSL writes 2048)
const SLICE = 4000;              // hashes between two turns of the event loop
const DEADLINE = 15000;          // ms for the whole read

const fail = code => { throw Object.assign(new Error(code), { code }); };
const pause = () => new Promise(res => setImmediate(res));

/* ---------- a bounded DER walker ---------- */
const SEQ = 0x30, SET = 0x31, OCTET = 0x04, INT = 0x02, OID = 0x06, CTX0 = 0xa0;

// One tag-length-value at `off`. Lengths are checked against `end`; indefinite lengths and multi-byte tags are
// refused (no PKCS#12 writer uses either).
function tlv(buf, off, end, depth) {
  if (depth > MAX_DEPTH || off + 2 > end) fail('bad_file');
  const tag = buf[off];
  if ((tag & 0x1f) === 0x1f) fail('bad_file');
  let p = off + 1, len = buf[p++];
  if (len === 0x80) fail('bad_file');
  if (len > 0x80) {
    const n = len & 0x7f;
    if (n > 4 || p + n > end) fail('bad_file');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p++];
  }
  if (p + len > end) fail('bad_file');
  return { tag, start: p, end: p + len, depth };
}
const root = buf => tlv(buf, 0, buf.length, 0);
// The TLVs inside a constructed one.
function items(buf, node, max) {
  const out = [];
  let off = node.start;
  while (off < node.end) {
    if (out.length >= (max || MAX_ITEMS)) fail('bad_file');
    const c = tlv(buf, off, node.end, node.depth + 1);
    out.push(c);
    off = c.end;
  }
  return out;
}
const want = (node, tag) => { if (!node || node.tag !== tag) fail('bad_file'); return node; };
const body = (buf, node) => buf.subarray(node.start, node.end);
function oidOf(buf, node) {
  want(node, OID);
  const b = body(buf, node);
  if (!b.length || b.length > 32) fail('bad_file');
  const out = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) {
    v = v * 128 + (b[i] & 0x7f);
    if (v > Number.MAX_SAFE_INTEGER) fail('bad_file');
    if (!(b[i] & 0x80)) { out.push(v); v = 0; }
  }
  return out.join('.');
}
function intOf(buf, node) {
  want(node, INT);
  const b = body(buf, node);
  if (!b.length || b.length > 5 || b[0] & 0x80) fail('bad_file'); // positive, and small enough to count with
  let v = 0;
  for (let i = 0; i < b.length; i++) v = v * 256 + b[i];
  return v;
}

/* ---------- RC2 (RFC 2268), the cipher the legacy files encrypt their certificates with ---------- */
const PITABLE = Buffer.from([
  217, 120, 249, 196, 25, 221, 181, 237, 40, 233, 253, 121, 74, 160, 216, 157,
  198, 126, 55, 131, 43, 118, 83, 142, 98, 76, 100, 136, 68, 139, 251, 162,
  23, 154, 89, 245, 135, 179, 79, 19, 97, 69, 109, 141, 9, 129, 125, 50,
  189, 143, 64, 235, 134, 183, 123, 11, 240, 149, 33, 34, 92, 107, 78, 130,
  84, 214, 101, 147, 206, 96, 178, 28, 115, 86, 192, 20, 167, 140, 241, 220,
  18, 117, 202, 31, 59, 190, 228, 209, 66, 61, 212, 48, 163, 60, 182, 38,
  111, 191, 14, 218, 70, 105, 7, 87, 39, 242, 29, 155, 188, 148, 67, 3,
  248, 17, 199, 246, 144, 239, 62, 231, 6, 195, 213, 47, 200, 102, 30, 215,
  8, 232, 234, 222, 128, 82, 238, 247, 132, 170, 114, 172, 53, 77, 106, 42,
  150, 26, 210, 113, 90, 21, 73, 116, 75, 159, 208, 94, 4, 24, 164, 236,
  194, 224, 65, 110, 15, 81, 203, 204, 36, 145, 175, 80, 161, 244, 112, 57,
  153, 124, 58, 133, 35, 184, 180, 122, 252, 2, 54, 91, 37, 85, 151, 49,
  45, 93, 250, 152, 227, 138, 146, 174, 5, 223, 41, 16, 103, 108, 186, 201,
  211, 0, 230, 207, 225, 158, 168, 44, 99, 22, 1, 63, 88, 226, 137, 169,
  13, 56, 52, 27, 171, 51, 255, 176, 187, 72, 12, 95, 185, 177, 205, 46,
  197, 243, 219, 71, 229, 165, 156, 119, 10, 166, 32, 104, 254, 127, 193, 173
]);
const ROT = [1, 2, 3, 5];
const rol = (w, n) => ((w << n) | (w >>> (16 - n))) & 0xffff;
const ror = (w, n) => ((w >>> n) | (w << (16 - n))) & 0xffff;

// The expanded key: 64 sixteen-bit words from the key bytes and the effective key length in bits.
function rc2Expand(key, bits) {
  if (!key.length || key.length > 128 || bits < 8 || bits > 1024) fail('unsupported');
  const L = Buffer.alloc(128);
  key.copy(L, 0);
  const T = key.length, T8 = Math.ceil(bits / 8), TM = 255 % (1 << (8 + bits - 8 * T8));
  for (let i = T; i < 128; i++) L[i] = PITABLE[(L[i - 1] + L[i - T]) & 255];
  L[128 - T8] = PITABLE[L[128 - T8] & TM];
  for (let i = 127 - T8; i >= 0; i--) L[i] = PITABLE[L[i + 1] ^ L[i + T8]];
  const K = new Array(64);
  for (let i = 0; i < 64; i++) K[i] = L[2 * i] | (L[2 * i + 1] << 8);
  return K;
}
// One 8-byte block in place (R: four 16-bit words), encrypted or decrypted: 16 mixing rounds with a mashing round
// after the fifth and the eleventh.
function rc2Block(K, R, decrypt) {
  if (!decrypt) {
    let j = 0;
    const mix = () => {
      for (let i = 0; i < 4; i++) {
        R[i] = (R[i] + K[j++] + (R[(i + 3) % 4] & R[(i + 2) % 4]) + (~R[(i + 3) % 4] & R[(i + 1) % 4])) & 0xffff;
        R[i] = rol(R[i], ROT[i]);
      }
    };
    const mash = () => { for (let i = 0; i < 4; i++) R[i] = (R[i] + K[R[(i + 3) % 4] & 63]) & 0xffff; };
    for (let r = 0; r < 5; r++) mix();
    mash();
    for (let r = 0; r < 6; r++) mix();
    mash();
    for (let r = 0; r < 5; r++) mix();
    return R;
  }
  let j = 63;
  const unmix = () => {
    for (let i = 3; i >= 0; i--) {
      R[i] = ror(R[i], ROT[i]);
      R[i] = (R[i] - K[j--] - (R[(i + 3) % 4] & R[(i + 2) % 4]) - (~R[(i + 3) % 4] & R[(i + 1) % 4])) & 0xffff;
    }
  };
  const unmash = () => { for (let i = 3; i >= 0; i--) R[i] = (R[i] - K[R[(i + 3) % 4] & 63]) & 0xffff; };
  for (let r = 0; r < 5; r++) unmix();
  unmash();
  for (let r = 0; r < 6; r++) unmix();
  unmash();
  for (let r = 0; r < 5; r++) unmix();
  return R;
}
// RC2 in CBC with PKCS#7 padding.
function rc2Cbc(key, bits, iv, data, decrypt) {
  if (iv.length !== 8 || !data.length || data.length % 8) fail(decrypt ? 'bad_password' : 'bad_file');
  const K = rc2Expand(key, bits), R = new Uint16Array(4);
  const out = Buffer.alloc(data.length);
  let chain = Buffer.from(iv);
  for (let p = 0; p < data.length; p += 8) {
    const block = data.subarray(p, p + 8);
    if (decrypt) {
      for (let i = 0; i < 4; i++) R[i] = block[2 * i] | (block[2 * i + 1] << 8);
      rc2Block(K, R, true);
      for (let i = 0; i < 4; i++) { out[p + 2 * i] = (R[i] & 255) ^ chain[2 * i]; out[p + 2 * i + 1] = (R[i] >> 8) ^ chain[2 * i + 1]; }
      chain = Buffer.from(block);
    } else {
      for (let i = 0; i < 4; i++) R[i] = (block[2 * i] ^ chain[2 * i]) | ((block[2 * i + 1] ^ chain[2 * i + 1]) << 8);
      rc2Block(K, R, false);
      for (let i = 0; i < 4; i++) { out[p + 2 * i] = R[i] & 255; out[p + 2 * i + 1] = R[i] >> 8; }
      chain = out.subarray(p, p + 8);
    }
  }
  return decrypt ? unpad(out) : out;
}
function pad(data) {
  const n = 8 - (data.length % 8);
  return Buffer.concat([data, Buffer.alloc(n, n)]);
}
function unpad(out) {
  const n = out[out.length - 1];
  if (!n || n > 8 || n > out.length) fail('bad_password');
  for (let i = out.length - n; i < out.length; i++) if (out[i] !== n) fail('bad_password');
  return out.subarray(0, out.length - n);
}

/* ---------- the key derivations ---------- */
// A password as PKCS#12 wants it: UTF-16 big-endian with two trailing zero bytes.
function bmp(pw) {
  const b = Buffer.from(String(pw), 'utf16le');
  b.swap16();
  return Buffer.concat([b, Buffer.alloc(2)]);
}
const spread = (src, v) => { // src repeated to a whole number of v-byte blocks (empty stays empty)
  if (!src.length) return Buffer.alloc(0);
  const out = Buffer.alloc(Math.ceil(src.length / v) * v);
  for (let i = 0; i < out.length; i++) out[i] = src[i % src.length];
  return out;
};

// The hashes a .p12 may use, with the block size RFC 7292 gives each (v) and the length of its digest (u).
const HASHES = { sha1: { v: 64, u: 20 }, sha256: { v: 64, u: 32 }, sha384: { v: 128, u: 48 }, sha512: { v: 128, u: 64 } };
// RFC 7292 B.2: the derivation the legacy ciphers and the MAC use. id 1 gives a key, 2 an iv, 3 the MAC key.
// Hashing runs here, so it pauses every SLICE rounds and gives up at the deadline.
async function kdf(hash, pass, salt, iter, id, len, clock) {
  if (!Number.isInteger(iter) || iter < 1 || iter > MAX_LEGACY) fail('unsupported');
  if (!HASHES[hash]) fail('unsupported');
  const v = HASHES[hash].v, u = HASHES[hash].u;
  const D = Buffer.alloc(v, id);
  const I = Buffer.concat([spread(salt, v), spread(pass, v)]);
  const out = Buffer.alloc(Math.ceil(len / u) * u);
  for (let piece = 0; piece * u < len; piece++) {
    let A = crypto.createHash(hash).update(D).update(I).digest();
    for (let i = 1; i < iter; i++) {
      A = crypto.createHash(hash).update(A).digest();
      if (i % SLICE === 0) { if (Date.now() > clock.until) fail('unsupported'); await pause(); }
    }
    A.copy(out, piece * u);
    if ((piece + 1) * u >= len) break;
    const B = spread(A, v);
    for (let j = 0; j < I.length; j += v) { // each v-byte block of I: + B + 1
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) { const t = I[j + k] + B[k] + carry; I[j + k] = t & 255; carry = t >> 8; }
    }
  }
  return out.subarray(0, len);
}
const pbkdf2 = (pass, salt, iter, len, hash) => new Promise((res, rej) => {
  crypto.pbkdf2(pass, salt, iter, len, hash, (err, key) => (err ? rej(Object.assign(new Error('bad_file'), { code: 'bad_file' })) : res(key)));
});

/* ---------- the encryption schemes ---------- */
const PBE = {
  '1.2.840.113549.1.12.1.3': { kind: 'legacy', cipher: 'des-ede3-cbc', keyLen: 24, ivLen: 8 },   // SHA1 and 3-key 3DES
  '1.2.840.113549.1.12.1.6': { kind: 'legacy', cipher: 'rc2-40', keyLen: 5, ivLen: 8, bits: 40 } // SHA1 and 40-bit RC2
};
const PRF = { '1.2.840.113549.2.7': 'sha1', '1.2.840.113549.2.9': 'sha256', '1.2.840.113549.2.11': 'sha512' };
const AES = { '2.16.840.1.101.3.4.1.2': { cipher: 'aes-128-cbc', keyLen: 16 }, '2.16.840.1.101.3.4.1.42': { cipher: 'aes-256-cbc', keyLen: 32 } };
const PBES2 = '1.2.840.113549.1.5.13', PBKDF2 = '1.2.840.113549.1.5.12';
const MAC_HASH = { '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512' };

// AlgorithmIdentifier plus the bytes it covers -> the plain bytes. The two schemes read the password differently:
// the legacy ones take it UTF-16 with its trailing zeros (pass.bmp), PBES2 takes the plain characters (pass.utf8).
async function decrypt(buf, algo, data, pass, clock) {
  const parts = items(buf, want(algo, SEQ));
  const id = oidOf(buf, parts[0]);
  const scheme = PBE[id];
  if (scheme) {
    const p = items(buf, want(parts[1], SEQ));
    const salt = Buffer.from(body(buf, want(p[0], OCTET))), iter = intOf(buf, p[1]);
    if (salt.length > 1024) fail('bad_file');
    const key = await kdf('sha1', pass.bmp, salt, iter, 1, scheme.keyLen, clock);
    const iv = await kdf('sha1', pass.bmp, salt, iter, 2, scheme.ivLen, clock);
    if (scheme.cipher === 'rc2-40') return rc2Cbc(key, scheme.bits, iv, data, true);
    return block(scheme.cipher, key, iv, data);
  }
  if (id !== PBES2) fail('unsupported');
  const p = items(buf, want(parts[1], SEQ));
  const kdfParts = items(buf, want(p[0], SEQ));
  if (oidOf(buf, kdfParts[0]) !== PBKDF2) fail('unsupported');
  const kp = items(buf, want(kdfParts[1], SEQ));
  const salt = Buffer.from(body(buf, want(kp[0], OCTET))), iter = intOf(buf, kp[1]);
  if (salt.length > 1024) fail('bad_file');
  if (iter < 1 || iter > MAX_PBKDF2) fail('unsupported');
  let hash = 'sha1';
  kp.slice(2).forEach(n => { if (n.tag === SEQ) { const h = PRF[oidOf(buf, items(buf, n)[0])]; if (!h) fail('unsupported'); hash = h; } });
  const encParts = items(buf, want(p[1], SEQ));
  const aes = AES[oidOf(buf, encParts[0])];
  if (!aes) fail('unsupported');
  const iv = Buffer.from(body(buf, want(encParts[1], OCTET)));
  if (iv.length !== 16) fail('bad_file');
  const key = await pbkdf2(pass.utf8, salt, iter, aes.keyLen, hash);
  if (Date.now() > clock.until) fail('unsupported');
  return block(aes.cipher, key, iv, data);
}
function block(cipher, key, iv, data) {
  try {
    const d = crypto.createDecipheriv(cipher, key, iv);
    return Buffer.concat([d.update(data), d.final()]);
  } catch (e) { fail('bad_password'); } // a wrong password shows up as padding that does not add up
  return null;
}

/* ---------- the bags ---------- */
const DATA = '1.2.840.113549.1.7.1', ENCRYPTED = '1.2.840.113549.1.7.6';
const KEY_BAG = '1.2.840.113549.1.12.10.1.1', SHROUDED = '1.2.840.113549.1.12.10.1.2';
const CERT_BAG = '1.2.840.113549.1.12.10.1.3', X509 = '1.2.840.113549.1.9.22.1';

// SafeContents: certificate bags and the first key bag; anything else (CRLs, secrets, attributes) is ignored.
async function bags(buf, node, out, pass, clock) {
  items(buf, want(node, SEQ)).forEach(bag => {
    const parts = items(buf, want(bag, SEQ));
    const id = oidOf(buf, parts[0]);
    const value = items(buf, want(parts[1], CTX0))[0];
    if (id === CERT_BAG) {
      const cert = items(buf, want(value, SEQ));
      if (oidOf(buf, cert[0]) !== X509) return; // another kind of certificate: not ours
      const der = body(buf, items(buf, want(cert[1], CTX0))[0]);
      if (out.certs.length < MAX_CERTS) out.certs.push(Buffer.from(der));
    } else if (id === KEY_BAG && !out.key) {
      out.key = Buffer.from(buf.subarray(value.start - headerLen(buf, value), value.end)); // PrivateKeyInfo as it stands
    } else if (id === SHROUDED && !out.shrouded) {
      out.shrouded = value;
    }
  });
  if (out.shrouded && !out.key) {
    const parts = items(buf, want(out.shrouded, SEQ));
    out.key = await decrypt(buf, parts[0], body(buf, want(parts[1], OCTET)), pass, clock);
    out.shrouded = null;
  }
}
// How many bytes the tag and length of a node take (to hand a whole TLV back, not only its content).
function headerLen(buf, node) {
  const len = node.end - node.start;
  if (len < 0x80) return 2;
  let n = 1;
  for (let v = len; v > 0xff; v = Math.floor(v / 256)) n++;
  return 2 + n;
}

/* ---------- the file ---------- */
// buf: the file's bytes. password: a string ('' for none). Resolves to { certs (DER), key (PKCS#8 DER or null),
// macOk }. Rejects with code 'bad_password', 'bad_file' or 'unsupported'.
async function read(buf, password) {
  const clock = { until: Date.now() + DEADLINE };
  try {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    if (!data.length || data.length > MAX_FILE) fail('bad_file');
    const pfx = items(data, want(root(data), SEQ));
    if (intOf(data, pfx[0]) !== 3) fail('bad_file');
    const info = items(data, want(pfx[1], SEQ));
    if (oidOf(data, info[0]) !== DATA) fail('unsupported'); // a signed PFX: not written by any TAK tool
    const safeDer = want(items(data, want(info[1], CTX0))[0], OCTET);
    const pass = typeof password === 'string' ? password : '';
    // The MAC decides whether the password is right, before anything is decrypted.
    let macOk = false;
    let forms = [bmp(pass)];
    if (pfx[2]) {
      const mac = items(data, want(pfx[2], SEQ));
      const digestInfo = items(data, want(mac[0], SEQ));
      const hash = MAC_HASH[oidOf(data, items(data, want(digestInfo[0], SEQ))[0])];
      if (!hash) fail('unsupported');
      const expect = Buffer.from(body(data, want(digestInfo[1], OCTET)));
      const salt = Buffer.from(body(data, want(mac[1], OCTET)));
      const iter = mac[2] ? intOf(data, mac[2]) : 1;
      if (salt.length > 1024) fail('bad_file');
      // An empty password is written as the two zero bytes by the standard and as nothing at all by some tools.
      if (!pass) forms = [bmp(''), Buffer.alloc(0)];
      const covered = body(data, safeDer);
      for (const form of forms) {
        const key = await kdf(hash, form, salt, iter, 3, HASHES[hash].u, clock);
        const got = crypto.createHmac(hash, key).update(covered).digest();
        if (got.length === expect.length && crypto.timingSafeEqual(got, expect)) { macOk = true; forms = [form]; break; }
      }
      if (!macOk) fail('bad_password');
    }
    const pw = { bmp: forms[0], utf8: Buffer.from(pass, 'utf8') };
    const out = { certs: [], key: null, shrouded: null };
    const inner = body(data, safeDer);
    for (const safe of items(inner, want(root(inner), SEQ))) {
      const parts = items(inner, want(safe, SEQ));
      const kind = oidOf(inner, parts[0]);
      if (kind === DATA) {
        const plain = body(inner, want(items(inner, want(parts[1], CTX0))[0], OCTET));
        await bags(plain, root(plain), out, pw, clock);
      } else if (kind === ENCRYPTED) {
        const ed = items(inner, want(items(inner, want(parts[1], CTX0))[0], SEQ));
        const eci = items(inner, want(ed[1], SEQ));
        const content = eci[2];
        if (!content || content.tag !== 0x80) fail('bad_file'); // [0] IMPLICIT, as every writer puts it
        const plain = await decrypt(inner, eci[1], body(inner, content), pw, clock);
        await bags(plain, root(plain), out, pw, clock);
      } // anything else (enveloped, signed): ignored
      if (Date.now() > clock.until) fail('unsupported');
    }
    if (!out.certs.length && !out.key) fail('bad_file');
    return { certs: out.certs, key: out.key, macOk };
  } catch (e) {
    if (e && (e.code === 'bad_password' || e.code === 'bad_file' || e.code === 'unsupported')) throw e;
    fail('bad_file'); // nothing else ever leaves this module
  }
  return null;
}

/* ---------- PEM text (.pem, .crt, .cer, and whatever an administrator pastes together) ---------- */
// Certificates and a key from PEM text, found by walking the text once (a pattern that searches for the end of
// each block would read the whole text again for every block).
function pem(input, password) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input || ''), 'utf8');
  if (!data.length || data.length > MAX_FILE) fail('bad_file');
  const text = data.toString('latin1');
  const out = { certs: [], key: null, macOk: true };
  let at = 0, blocks = 0;
  for (;;) {
    const begin = text.indexOf('-----BEGIN ', at);
    if (begin < 0 || ++blocks > MAX_CERTS + 4) break;
    const nameEnd = text.indexOf('-----', begin + 11);
    if (nameEnd < 0) break;
    const kind = text.slice(begin + 11, nameEnd);
    at = nameEnd + 5;
    if (!/^[A-Z0-9 ]{1,40}$/.test(kind)) continue;
    const end = text.indexOf('-----END ' + kind + '-----', at);
    if (end < 0) continue; // a block that was never ended: the ones after it are still read
    const b64 = text.slice(at, end).replace(/[^A-Za-z0-9+/=]/g, '');
    const whole = text.slice(begin, end + 9 + kind.length + 5);
    at = end + 9 + kind.length + 5;
    if (!b64 || b64.length > 2 << 20) fail('bad_file');
    if (/CERTIFICATE$/.test(kind) && kind !== 'ATTRIBUTE CERTIFICATE') {
      if (out.certs.length < MAX_CERTS) out.certs.push(Buffer.from(b64, 'base64'));
    } else if (/PRIVATE KEY$/.test(kind) && !out.key) {
      try {
        const key = crypto.createPrivateKey(/ENCRYPTED/.test(kind) ? { key: whole, passphrase: String(password || '') } : whole);
        out.key = key.export({ format: 'der', type: 'pkcs8' });
      } catch (e) { fail(/ENCRYPTED/.test(kind) ? 'bad_password' : 'bad_file'); }
    }
  }
  if (!out.certs.length && !out.key) {
    try { new crypto.X509Certificate(data); out.certs.push(Buffer.from(data)); } // a DER certificate
    catch (e) { fail('bad_file'); }
  }
  return out;
}

// (tests: the primitives, so that the test files can write legacy .p12 files of their own)
const _test = { rc2Expand, rc2Block, rc2Cbc, kdf, bmp, pad, tlv, headerLen, PITABLE, HASHES };
module.exports = { read, pem, _test };
