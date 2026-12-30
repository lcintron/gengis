'use strict';
// The desktop app's reader for the certificate files a TAK administrator hands out (electron/p12.js): RC2 against
// the vectors of RFC 2268, the legacy .p12 OpenSSL wrote with -legacy (the committed truststore), files written
// here both ways, wrong passwords, and hostile files - truncated at every byte, lengths lying, iteration counts
// over the cap - which must always end in one of the three codes and never hang.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const p12 = require('../electron/p12');
const certs = require('./support/certs');

const T = p12._test;
const FIXTURE = path.join(__dirname, 'fixtures', 'tak', 'trust-legacy.p12');
const CODES = ['bad_password', 'bad_file', 'unsupported'];
const hex = s => Buffer.from(s, 'hex');

// RFC 2268 section 5. (The whole cipher is written here: Node has no RC2, and the legacy files need it.)
const VECTORS = [
  ['0000000000000000', 63, '0000000000000000', 'ebb773f993278eff'],
  ['ffffffffffffffff', 64, 'ffffffffffffffff', '278b27e42e2f0d49'],
  ['3000000000000000', 64, '1000000000000001', '30649edf9be7d2c2'],
  ['88', 64, '0000000000000000', '61a8a244adacccf0'],
  ['88bca90e90875a', 64, '0000000000000000', '6ccf4308974c267f'],
  ['88bca90e90875a7f0f79c384627bafb2', 64, '0000000000000000', '1a807d272bbe5db1'],
  ['88bca90e90875a7f0f79c384627bafb2', 128, '0000000000000000', '2269552ab0f85ca6'],
  ['88bca90e90875a7f0f79c384627bafb216f80a6f85920584c42fceb0be255daf1e', 129, '0000000000000000', '5b78d3a43dfff1f1']
];
const oneBlock = (key, bits, data, decrypt) => {
  const K = T.rc2Expand(Buffer.from(key, 'hex'), bits), R = new Uint16Array(4), b = Buffer.from(data, 'hex');
  for (let i = 0; i < 4; i++) R[i] = b[2 * i] | (b[2 * i + 1] << 8);
  T.rc2Block(K, R, decrypt);
  const out = Buffer.alloc(8);
  for (let i = 0; i < 4; i++) { out[2 * i] = R[i] & 255; out[2 * i + 1] = R[i] >> 8; }
  return out.toString('hex');
};

test('RC2: the vectors of RFC 2268, both ways', () => {
  VECTORS.forEach(([key, bits, plain, cipher]) => {
    assert.equal(oneBlock(key, bits, plain, false), cipher, 'encrypt ' + key + '/' + bits);
    assert.equal(oneBlock(key, bits, cipher, true), plain, 'decrypt ' + key + '/' + bits);
  });
  // CBC chains and pads: a round trip of a length that is not a multiple of the block
  const key = hex('0001020304'), iv = hex('0a0b0c0d0e0f1011');
  const text = Buffer.from('one event, in RC2 with 40 bits');
  const enc = T.rc2Cbc(key, 40, iv, T.pad(text), false);
  assert.equal(enc.length % 8, 0);
  assert.notEqual(enc.toString('latin1'), text.toString('latin1'));
  assert.equal(T.rc2Cbc(key, 40, iv, enc, true).toString(), text.toString());
  // the wrong key shows up as padding that does not add up (or as nonsense: both are a wrong password)
  let other = null;
  try { other = T.rc2Cbc(hex('0001020305'), 40, iv, enc, true).toString(); } catch (e) { assert.equal(e.code, 'bad_password'); }
  if (other !== null) assert.notEqual(other, text.toString());
});

test('the committed truststore, written by OpenSSL with -legacy: certificates, no key', async () => {
  const r = await p12.read(fs.readFileSync(FIXTURE), 'atakatak');
  assert.equal(r.certs.length, 1);
  assert.equal(r.key, null, 'a truststore holds no private key, and none is committed');
  assert.equal(r.macOk, true);
  const x = new crypto.X509Certificate(r.certs[0]);
  assert.match(x.subject, /GenGIS TAK test truststore/);
  assert.equal(x.ca, true);
  // the same file with the wrong password says so, and says nothing else
  await assert.rejects(p12.read(fs.readFileSync(FIXTURE), 'wrong'), e => e.code === 'bad_password' && e.message === 'bad_password');
});

test('.p12 files written here: the legacy kind and the modern one, with and without a key', async () => {
  const pki = certs.pki({ san: ['takserver'] });
  for (const legacy of [true, false]) {
    const file = await certs.p12({ certs: [pki.client.certDer, pki.root.certDer], key: pki.client.keyDer, password: 'atakatak', legacy });
    const r = await p12.read(file, 'atakatak');
    assert.equal(r.certs.length, 2, legacy ? 'legacy' : 'modern');
    assert.equal(r.macOk, true);
    const key = crypto.createPrivateKey({ key: r.key, format: 'der', type: 'pkcs8' });
    assert.ok(r.certs.some(c => new crypto.X509Certificate(c).checkPrivateKey(key)), 'the key belongs to one of them');
    const trust = await certs.p12({ certs: [pki.root.certDer], nokeys: true, password: 'atakatak', legacy });
    const t = await p12.read(trust, 'atakatak');
    assert.equal(t.certs.length, 1);
    assert.equal(t.key, null);
    await assert.rejects(p12.read(file, 'atakatakk'), e => e.code === 'bad_password');
    await assert.rejects(p12.read(file, ''), e => e.code === 'bad_password');
  }
  // an empty password, which some tools write as two zero bytes and others as nothing at all
  const open = await certs.p12({ certs: [pki.root.certDer], nokeys: true, password: '', legacy: false });
  assert.equal((await p12.read(open, '')).certs.length, 1);
});

test('hostile files: truncated at every byte, lengths lying, nonsense - three codes and nothing else', async () => {
  const good = fs.readFileSync(FIXTURE);
  const started = Date.now();
  for (let cut = 0; cut < good.length; cut++) {
    try {
      const r = await p12.read(good.subarray(0, cut), 'atakatak');
      assert.ok(r.certs.length || r.key, 'at ' + cut);
    } catch (e) { assert.ok(CODES.includes(e.code), 'cut ' + cut + ': ' + (e && e.code) + ' ' + (e && e.message)); }
  }
  // every length byte claiming more than there is, and a few tag bytes turned into nonsense
  for (let i = 0; i < good.length; i += 3) {
    for (const v of [0xff, 0x84, 0x00]) {
      const bad = Buffer.from(good);
      bad[i] = v;
      try { await p12.read(bad, 'atakatak'); } catch (e) { assert.ok(CODES.includes(e.code), 'byte ' + i + '=' + v + ': ' + e.code); }
    }
  }
  for (const junk of [Buffer.alloc(0), Buffer.alloc(8), Buffer.from('not a p12 at all'), Buffer.from([0x30, 0x80, 0x02, 0x01, 0x03]), Buffer.alloc(5 << 20)]) {
    await assert.rejects(p12.read(junk, 'atakatak'), e => CODES.includes(e.code));
  }
  assert.ok(Date.now() - started < 60000, 'none of it hangs');
});

test('the MAC may be SHA-1, SHA-256, SHA-384 or SHA-512', async () => {
  const pki = certs.pki({ san: [] });
  for (const mac of ['sha1', 'sha256', 'sha384', 'sha512']) {
    const file = await certs.p12({ certs: [pki.client.certDer], key: pki.client.keyDer, password: 'atakatak', mac });
    const r = await p12.read(file, 'atakatak');
    assert.equal(r.macOk, true, mac);
    assert.equal(r.certs.length, 1, mac);
    assert.ok(r.key, mac);
    await assert.rejects(p12.read(file, 'wrong'), e => e.code === 'bad_password', mac);
  }
  // the block size each hash derives with (RFC 7292): 512 bits for the first two, 1024 for the others
  assert.deepEqual(T.HASHES.sha1, { v: 64, u: 20 });
  assert.deepEqual(T.HASHES.sha256, { v: 64, u: 32 });
  assert.deepEqual(T.HASHES.sha384, { v: 128, u: 48 });
  assert.deepEqual(T.HASHES.sha512, { v: 128, u: 64 });
});

test('iteration counts and time are capped', async () => {
  const salt = Buffer.from('12345678');
  await assert.rejects(T.kdf('sha1', T.bmp('x'), salt, 300000, 1, 5, { until: Date.now() + 10000 }), e => e.code === 'unsupported');
  await assert.rejects(T.kdf('sha1', T.bmp('x'), salt, 0, 1, 5, { until: Date.now() + 10000 }), e => e.code === 'unsupported');
  await assert.rejects(T.kdf('sha1', T.bmp('x'), salt, 100000, 1, 5, { until: Date.now() - 1 }), e => e.code === 'unsupported');
  // within the cap it still answers, and the same bytes as the file it came from (checked by the fixture above)
  const key = await T.kdf('sha1', T.bmp('atakatak'), salt, 2048, 1, 5, { until: Date.now() + 10000 });
  assert.equal(key.length, 5);
});

test('PEM text: certificates, a key, a DER certificate as it is', () => {
  const pki = certs.pki({ san: ['takserver'] });
  const bundle = p12.pem(pki.client.certPem + pki.root.certPem + pki.client.keyPem);
  assert.equal(bundle.certs.length, 2);
  const key = crypto.createPrivateKey({ key: bundle.key, format: 'der', type: 'pkcs8' });
  assert.ok(new crypto.X509Certificate(bundle.certs[0]).checkPrivateKey(key));
  const der = p12.pem(pki.root.certDer);
  assert.equal(der.certs.length, 1);
  assert.equal(der.key, null);
  assert.throws(() => p12.pem('nothing to see here'), e => e.code === 'bad_file');
  // a text full of beginnings that never end is read once, not once per beginning
  const started = Date.now();
  assert.throws(() => p12.pem('-----BEGIN CERTIFICATE-----\n'.repeat(20000)), e => e.code === 'bad_file');
  assert.ok(Date.now() - started < 2000, 'reading PEM does not get slower and slower');
  // an encrypted PEM key needs its password, and says so
  const locked = crypto.createPrivateKey(pki.client.keyPem).export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'secret' });
  assert.throws(() => p12.pem(pki.client.certPem + locked), e => e.code === 'bad_password');
  assert.equal(p12.pem(pki.client.certPem + locked, 'secret').certs.length, 1);
  assert.ok(p12.pem(pki.client.certPem + locked, 'secret').key);
});
