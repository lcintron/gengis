#!/usr/bin/env node
'use strict';
/* A stand-in TAK server to try the app's TAK link against, by hand: npm run tak:fake
 *
 *   --port 8089         the port to listen on (default: 8089)
 *   --host 127.0.0.1    the address to listen on (default: 127.0.0.1; another one is needed for a phone)
 *   --match             put the listening address in the server certificate, so no fingerprint step is needed
 *                       (left out: the certificate says "takserver" only, as TAK Server's own does)
 *   --contacts 5        how many contacts move about (default: 5)
 *   --modern            write the .p12 files the modern way (default: the legacy kind makeCert.sh writes)
 *
 * It makes a throwaway CA, a server certificate and a client certificate at every start, writes a connection
 * package into a new temporary folder and prints the path, then sends contacts, a marker, a polygon and a circle,
 * removes one contact after a minute, and prints the type and uid of everything it receives (passing it on to the
 * other clients). It contacts nothing and listens on 127.0.0.1 unless --host says otherwise. It is not a TAK
 * Server: it proves our side of the link, not the server's behavior. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const certs = require('../tests/support/certs');
const faketak = require('../tests/support/faketak');

const argv = process.argv.slice(2);
const flag = name => argv.includes('--' + name);
const value = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !/^--/.test(argv[i + 1]) ? argv[i + 1] : fallback;
};
const host = String(value('host', '127.0.0.1'));
const port = Number(value('port', 8089));
const count = Math.max(0, Math.min(50, Number(value('contacts', 5))));
const legacy = !flag('modern');

let firstAt = 0; // when the first client connected
const iso = t => new Date(t).toISOString();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function event(o) {
  const at = Date.now();
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<event version="2.0" uid="' + esc(o.uid) + '" type="' + esc(o.type)
    + '" how="' + (o.how || 'm-g') + '" time="' + iso(at) + '" start="' + iso(at) + '" stale="' + iso(at + (o.staleS || 120) * 1000) + '">'
    + '<point lat="' + o.lat.toFixed(6) + '" lon="' + o.lon.toFixed(6) + '" hae="' + (o.hae == null ? '9999999.0' : o.hae.toFixed(1)) + '" ce="9.0" le="9999999.0"/>'
    + '<detail>' + (o.detail || '') + '</detail></event>\n';
}

const TEAMS = ['Cyan', 'Green', 'Red', 'Blue', 'Yellow'];
const ROLES = ['Team Member', 'Team Lead', 'HQ', 'Sniper', 'Medic'];

(async () => {
  const san = flag('match') ? ['takserver', 'localhost', host] : [];
  let extras = () => {};
  const server = await faketak.start({
    host, port, san: san.length ? san : undefined, sanMatches: san.length ? true : false,
    // Every client that connects is given the picture as it stands, as a server would, and the minute before the
    // first removal is counted from the first connection, not from the start of the script.
    // The minute before the removal is counted from the first link that stayed open: a client that connects and
    // drops again (the fingerprint step refused, say) does not start it.
    onConnect: sock => {
      setTimeout(() => extras(), 300);
      setTimeout(() => { if (!firstAt && !sock.destroyed && server.sockets.has(sock)) firstAt = Date.now(); }, 2000);
    },
    onEvent: xml => {
      const uid = (/uid="([^"]{0,128})"/.exec(xml) || [])[1] || '?';
      const type = (/type="([^"]{0,64})"/.exec(xml) || [])[1] || '?';
      console.log('received: ' + type + '  ' + uid + '  (' + Buffer.byteLength(xml) + ' bytes)');
      server.push(xml); // passed on, as a server would - to the sender too, which tries the page's echo filter
    }
  });

  // The connection package, as an administrator would hand it out.
  const pki = server.pki;
  const client = await certs.p12({ certs: [pki.client.certDer, pki.root.certDer], key: pki.client.keyDer, password: 'atakatak', legacy });
  const trust = await certs.p12({ certs: [pki.root.certDer], nokeys: true, password: 'atakatak', legacy });
  const pref = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<preferences>\n'
    + '  <preference version="1" name="cot_streams">\n'
    + '    <entry key="count" class="class java.lang.Integer">1</entry>\n'
    + '    <entry key="description0" class="class java.lang.String">Fake TAK (test)</entry>\n'
    + '    <entry key="enabled0" class="class java.lang.Boolean">true</entry>\n'
    + '    <entry key="connectString0" class="class java.lang.String">' + esc(host) + ':' + server.port + ':ssl</entry>\n'
    + '    <entry key="caLocation0" class="class java.lang.String">cert/truststore-fake.p12</entry>\n'
    + '    <entry key="certificateLocation0" class="class java.lang.String">cert/client-fake.p12</entry>\n'
    + '    <entry key="caPassword0" class="class java.lang.String">atakatak</entry>\n'
    + '    <entry key="clientPassword0" class="class java.lang.String">atakatak</entry>\n'
    + '  </preference>\n</preferences>\n';
  const manifest = '<MissionPackageManifest version="2">\n  <Configuration>\n'
    + '    <Parameter name="uid" value="gengis-fake-tak"/>\n    <Parameter name="name" value="Fake TAK (test)"/>\n'
    + '    <Parameter name="onReceiveImport" value="true"/>\n  </Configuration>\n  <Contents>\n'
    + '    <Content ignore="false" zipEntry="cert/config.pref"/>\n'
    + '    <Content ignore="false" zipEntry="cert/client-fake.p12"/>\n'
    + '    <Content ignore="false" zipEntry="cert/truststore-fake.p12"/>\n  </Contents>\n</MissionPackageManifest>\n';
  const zip = certs.zip([
    { name: 'MANIFEST/manifest.xml', data: Buffer.from(manifest, 'utf8') },
    { name: 'cert/config.pref', data: Buffer.from(pref, 'utf8') },
    { name: 'cert/client-fake.p12', data: client },
    { name: 'cert/truststore-fake.p12', data: trust }
  ]);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gengis-fake-tak-'));
  const file = path.join(folder, 'fake-tak-connection.zip');
  fs.writeFileSync(file, zip);

  console.log('Fake TAK server listening on ' + host + ':' + server.port + (legacy ? '  (legacy .p12)' : '  (modern .p12)'));
  console.log('Connection package: ' + file);
  console.log('Server certificate: CN=' + pki.server.cn + (san.length ? ' (the address is in it: no fingerprint step)' : ' (the address is NOT in it: the fingerprint step appears)'));
  console.log('SHA-256: ' + pki.server.fingerprint);
  console.log('Import the package under Data, TAK, then tick "TAK server". Ctrl+C stops it. Nothing else is contacted.');
  console.log('This folder can be deleted afterwards: ' + folder);
  console.log('Started again later, it makes a new CA: the app then says the server is not from your CA (UNTRUSTED)');
  console.log('until this new package is imported. After that - the pin being the old certificate - it says the');
  console.log('certificate has changed (PIN_CHANGED) and asks again.');

  // Contacts going round in circles, a marker, a polygon and a circle; one contact is removed a minute after the
  // first client connects.
  const base = { lat: 48.8584, lon: 2.2945 };
  const uidOf = i => 'FAKE-CONTACT-' + (i + 1);
  let tick = 0, removed = false;
  const moving = setInterval(() => {
    tick++;
    for (let i = 0; i < count; i++) {
      if (i === 0 && removed) continue; // the one that was removed
      const a = (tick / 10) + (i * 2 * Math.PI) / Math.max(1, count);
      const detail = '<contact callsign="Fake ' + (i + 1) + '"/><__group name="' + TEAMS[i % TEAMS.length] + '" role="' + ROLES[i % ROLES.length] + '"/>'
        + '<track course="' + ((a * 180 / Math.PI) % 360).toFixed(1) + '" speed="3.5"/><remarks>Made by scripts/fake-tak.js</remarks><precisionlocation geopointsrc="GPS"/>';
      server.push(event({
        uid: uidOf(i), type: i % 4 === 1 ? 'a-h-G' : 'a-f-G-U-C', staleS: 75,
        lat: base.lat + 0.01 * Math.sin(a), lon: base.lon + 0.015 * Math.cos(a), hae: 35 + i, detail
      }));
    }
  }, 2000);
  extras = () => {
    server.push(event({ uid: 'FAKE-MARKER-1', type: 'b-m-p-s-m', staleS: 3600, lat: base.lat, lon: base.lon, detail: '<contact callsign="Tower"/><color argb="-65536"/><remarks>A marker from the fake server</remarks><archive/>' }));
    server.push(event({
      uid: 'FAKE-SHAPE-1', type: 'u-d-f', staleS: 3600, lat: base.lat, lon: base.lon,
      detail: '<contact callsign="Area"/><strokeColor value="-16711936"/><fillColor value="1073741824"/><strokeWeight value="3"/>'
        + '<link point="48.8650,2.2900"/><link point="48.8650,2.3100"/><link point="48.8550,2.3100"/><link point="48.8650,2.2900"/><archive/>'
    }));
    server.push(event({
      uid: 'FAKE-CIRCLE-1', type: 'u-d-c-c', staleS: 3600, lat: base.lat - 0.005, lon: base.lon + 0.02,
      detail: '<contact callsign="Circle"/><shape><ellipse major="400" minor="400" angle="0"/></shape><strokeColor value="-256"/><archive/>'
    }));
  };
  const again = setInterval(() => extras(), 60000);
  // A minute after the first client connects (not after the script starts), one contact is taken away again.
  const remove = setInterval(() => {
    if (removed || !firstAt || Date.now() - firstAt < 60000) return;
    removed = true;
    console.log('removing ' + uidOf(0) + ' (t-x-d-d)');
    server.push(event({ uid: 'FAKE-DELETE-1', type: 't-x-d-d', staleS: 60, lat: 0, lon: 0, detail: '<link uid="' + uidOf(0) + '" relation="none" type="none"/><_forcedelete/>' }));
  }, 1000);

  const stop = () => {
    clearInterval(moving); clearInterval(again); clearInterval(remove);
    server.close().then(() => { console.log('stopped'); process.exit(0); });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch(err => {
  console.error('could not start: ' + (err && err.code === 'EADDRINUSE' ? 'that port is in use' : (err && err.message) || 'unknown'));
  process.exit(1);
});
