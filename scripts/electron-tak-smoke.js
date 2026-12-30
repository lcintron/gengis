#!/usr/bin/env node
/* The desktop app's live TAK link, driven without a person: npm run smoke:tak
 *
 * It starts the stand-in TAK server (tests/support/faketak.js) on 127.0.0.1 with certificates made in memory for
 * this run, writes the connection package an administrator would hand out, and then drives the real app from this
 * tree through the whole of it: the package is imported, the server's address comes from it, the link is switched on
 * in the panel, the fingerprint step appears (the certificate carries the name TAK Server's own tools give it, so
 * the address does not match), a wrong fingerprint is refused and the right one connects. After that it watches the
 * picture arrive, copies a contact into the project, sends an object from the object's own menu and finds it at the
 * server once, removes it again, switches on the position, the drones and the keep-alive ping and sees each of them
 * go out - and nothing of them before their switch - then has the server drop the link and come back with a new
 * certificate of the same CA, which must stop the link as PIN_CHANGED. Switched off, nothing is connected.
 *
 * Everything is clicked in the real panel and the real menus wherever a person would click. The two native dialogs
 * cannot be clicked, so electron/tak.js reads the file to import from GENGIS_TAK_TEST_PACKAGE and the fingerprint to
 * confirm from GENGIS_TAK_TEST_PIN, both only while the app is not packaged.
 *
 * Everything it writes goes in a folder of its own under the system's temporary directory - its Electron user data,
 * its projects folder and the connection package - and that folder is removed at the end. It never touches the
 * user's own app data, their Documents or their Downloads. It contacts nothing but 127.0.0.1 (the app's own base map
 * tiles aside, which it needs no tile of).
 *
 *   --shots <folder>   also save pictures of the window at each step into that folder (made if it is not there)
 *
 * Exit code 0 if everything held, 1 with a line saying what did not.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const certs = require(path.join(ROOT, 'tests', 'support', 'certs'));
const faketak = require(path.join(ROOT, 'tests', 'support', 'faketak'));

const STEP = [];
const say = (ok, what) => { STEP.push((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) throw new Error(what); };
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : ''; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Waits for something to become true, in this process (the page has its own waitForFunction).
async function until(fn, why, ms) {
  const end = Date.now() + (ms || 20000);
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + why);
    await sleep(100);
  }
}

// The connection package, as an administrator hands it out: the client certificate, the truststore and the
// config.pref that names the server, in one zip.
async function connectionPackage(pki, host, port, file) {
  const client = await certs.p12({ certs: [pki.client.certDer, pki.root.certDer], key: pki.client.keyDer, password: 'atakatak', legacy: true });
  const trust = await certs.p12({ certs: [pki.root.certDer], nokeys: true, password: 'atakatak', legacy: true });
  const pref = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<preferences>\n'
    + '  <preference version="1" name="cot_streams">\n'
    + '    <entry key="count" class="class java.lang.Integer">1</entry>\n'
    + '    <entry key="description0" class="class java.lang.String">Smoke TAK</entry>\n'
    + '    <entry key="enabled0" class="class java.lang.Boolean">true</entry>\n'
    + '    <entry key="connectString0" class="class java.lang.String">' + host + ':' + port + ':ssl</entry>\n'
    + '    <entry key="caLocation0" class="class java.lang.String">cert/truststore.p12</entry>\n'
    + '    <entry key="certificateLocation0" class="class java.lang.String">cert/client.p12</entry>\n'
    + '    <entry key="caPassword0" class="class java.lang.String">atakatak</entry>\n'
    + '    <entry key="clientPassword0" class="class java.lang.String">atakatak</entry>\n'
    + '  </preference>\n</preferences>\n';
  const manifest = '<MissionPackageManifest version="2">\n  <Configuration>\n'
    + '    <Parameter name="uid" value="gengis-smoke-tak"/>\n    <Parameter name="name" value="Smoke TAK"/>\n'
    + '    <Parameter name="onReceiveImport" value="true"/>\n  </Configuration>\n  <Contents>\n'
    + '    <Content ignore="false" zipEntry="cert/config.pref"/>\n'
    + '    <Content ignore="false" zipEntry="cert/client.p12"/>\n'
    + '    <Content ignore="false" zipEntry="cert/truststore.p12"/>\n  </Contents>\n</MissionPackageManifest>\n';
  fs.writeFileSync(file, certs.zip([
    { name: 'MANIFEST/manifest.xml', data: Buffer.from(manifest, 'utf8') },
    { name: 'cert/config.pref', data: Buffer.from(pref, 'utf8') },
    { name: 'cert/client.p12', data: client },
    { name: 'cert/truststore.p12', data: trust }
  ]));
}

/* ---------- the picture the server sends ---------- */
const AT = { lat: 48.8584, lon: 2.2945 }; // (a place on the map; the run needs no tile of it)
const iso = t => new Date(t).toISOString();
function event(o) {
  const at = Date.now();
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<event version="2.0" uid="' + o.uid + '" type="' + o.type
    + '" how="m-g" time="' + iso(at) + '" start="' + iso(at) + '" stale="' + iso(at + (o.staleS || 600) * 1000) + '">'
    + '<point lat="' + o.lat.toFixed(6) + '" lon="' + o.lon.toFixed(6) + '" hae="' + (o.hae == null ? '9999999.0' : o.hae.toFixed(1)) + '" ce="9.0" le="9999999.0"/>'
    + '<detail>' + (o.detail || '') + '</detail></event>\n';
}
const PICTURE = [
  event({ uid: 'SMOKE-CONTACT-1', type: 'a-f-G-U-C', lat: AT.lat, lon: AT.lon, hae: 35,
    detail: '<contact callsign="Smoke 1"/><__group name="Cyan" role="Team Lead"/><track course="90.5" speed="3.5"/><remarks>From the stand-in server</remarks>' }),
  event({ uid: 'SMOKE-CONTACT-2', type: 'a-h-G', lat: AT.lat + 0.004, lon: AT.lon + 0.004,
    detail: '<contact callsign="Smoke 2"/><__group name="Red" role="Sniper"/>' }),
  event({ uid: 'SMOKE-MARKER-1', type: 'b-m-p-s-m', lat: AT.lat - 0.003, lon: AT.lon + 0.002,
    detail: '<contact callsign="Tower"/><color argb="-65536"/><remarks>A marker</remarks><archive/>' }),
  event({ uid: 'SMOKE-SHAPE-1', type: 'u-d-f', lat: AT.lat, lon: AT.lon,
    detail: '<contact callsign="Area"/><strokeColor value="-16711936"/><fillColor value="1073741824"/><strokeWeight value="3"/>'
      + '<link point="48.8620,2.2900"/><link point="48.8620,2.3000"/><link point="48.8560,2.3000"/><link point="48.8620,2.2900"/><archive/>' }),
  event({ uid: 'SMOKE-CIRCLE-1', type: 'u-d-c-c', lat: AT.lat - 0.005, lon: AT.lon - 0.004,
    detail: '<contact callsign="Circle"/><shape><ellipse major="300" minor="300" angle="360"/></shape><strokeColor value="-256"/><archive/>' })
];

async function main() {
  const { _electron: electron } = require('playwright');
  const shots = arg('--shots');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const pictures = [];

  // A world of this run's own.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gengis-tak-smoke-'));
  const userData = path.join(scratch, 'user-data');
  const projects = path.join(scratch, 'projects');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(projects, { recursive: true });
  fs.writeFileSync(path.join(userData, 'desktop-files.json'), JSON.stringify({ folder: projects, projects: {}, approved: [], recent: [] }, null, 1));
  const pkgFile = path.join(scratch, 'smoke-tak-connection.zip');

  let app = null, page = null, server = null, second = null, failed = true;
  try {
    // 1. the stand-in server, with a certificate that carries the name TAK Server's own tools give it ("takserver")
    //    and not the address: the fingerprint step is what a person really meets.
    const received = [];
    const start = (pki, port) => faketak.start({
      host: '127.0.0.1', port: port || 0, pki, sanMatches: false,
      // passed on to every client, the sender included: that is what tries the page's echo filter
      onEvent: xml => { received.push(xml); server.push(xml); }
    });
    server = await start();
    const pki = server.pki;
    await connectionPackage(pki, '127.0.0.1', server.port, pkgFile);
    say(server.port > 0, 'the stand-in TAK server listens on 127.0.0.1:' + server.port);

    // 2. the real app, with its own user data and the two test hooks
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData],
      cwd: ROOT,
      timeout: 60000,
      env: Object.assign({}, process.env, { GENGIS_TAK_TEST_PACKAGE: pkgFile, GENGIS_TAK_TEST_PIN: '' })
    });
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(String((e && (e.stack || e.message)) || e)));
    // The window is never to take the keyboard from the person at this computer: pictures are taken of the page
    // itself (webContents.capturePage), which needs no focus.
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) { w.blur(); w.setMinimumSize(360, 400); } });
    // A picture of the page itself, which needs no focus and no screen: the window may be behind anything. (A moment
    // first: what has just been clicked into being is drawn on the next frame, and the picture is of what is drawn.)
    const shot = async name => {
      if (!shots) return;
      await sleep(400);
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0];
        const img = await w.webContents.capturePage();
        return img.toPNG().toString('base64');
      });
      fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(png, 'base64'));
      pictures.push(name + '.png');
    };
    // the block, where a person reading the panel would have it
    const block = () => page.evaluate(() => {
      const d = document.getElementById('takSource');
      if (d) d.scrollIntoView({ block: 'start' });
      window.scrollTo(0, 0); // (the panel scrolls; the page itself has nowhere to go)
    });
    const size = (x, y) => app.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0].setSize(s.x, s.y); }, { x, y });
    const pin = v => app.evaluate((e, value) => { process.env.GENGIS_TAK_TEST_PIN = value; }, v);

    await page.waitForFunction(() => window.MB && MB.test && MB.test.ready(), null, { timeout: 60000 });
    say(true, 'the app starts and the map is ready');
    await page.evaluate(at => { MB.newProject(); MB.state.projectName = 'TAK smoke'; MB.test.setView(at.lat, at.lon, 13); }, AT);

    // 3. the TAK block in the Data panel, before anything is set up
    await page.click('.tabs button[data-tab="data"]');
    await page.waitForSelector('#takSource');
    await page.evaluate(() => { const d = document.getElementById('takSource'); if (!d.open) d.querySelector('summary').click(); });
    await page.waitForSelector('#takItem');
    const first = await page.evaluate(() => ({
      cert: document.getElementById('takCert').textContent,
      status: document.getElementById('takStatus').textContent,
      on: document.querySelector('#takItem [data-act="tak-toggle"]').checked
    }));
    say(first.cert === 'No certificate yet' && first.status === 'Off' && !first.on, 'the block says there is no certificate and nothing is connected');
    await block();
    await shot('01-tak-before-setup');

    // 4. Import connection package (the file dialog is the test hook)
    await page.click('#takItem [data-act="tak-import"]');
    await until(() => page.evaluate(() => document.getElementById('takCert').textContent.startsWith('Certificate:')), 'the certificate to be stored');
    const imported = await page.evaluate(() => ({
      cert: document.getElementById('takCert').textContent,
      host: document.querySelector('#takItem .tak-host').value
    }));
    say(imported.cert.includes('user1'), 'the package is imported and the certificate is the user\'s: ' + imported.cert);
    say(imported.host === '127.0.0.1:' + server.port, 'and the server\'s address comes from the package: ' + imported.host);
    await block();
    await shot('02-tak-after-import');

    // 5. switched on in the panel: the certificate's name is not the address, so the fingerprint step appears
    await page.click('#takItem [data-act="tak-toggle"]');
    await until(() => page.evaluate(() => MB.tak.rt.code === 'NAME_MISMATCH'), 'the name mismatch');
    const shown = await page.waitForSelector('#takItem [data-act="tak-check"]', { state: 'visible', timeout: 10000 }).then(() => true, () => false);
    const waiting = await page.evaluate(() => ({
      status: document.getElementById('takStatus').textContent,
      err: document.getElementById('takStatus').classList.contains('err'),
      dot: MB.tak.dot()[0],
      items: MB.tak.items.size
    }));
    say(waiting.status === 'The server\'s certificate is for another name. Check it once to connect.', 'the fingerprint step is really needed: ' + waiting.status);
    say(waiting.err && waiting.dot === 'off' && waiting.items === 0, 'nothing is connected and nothing was drawn before it');
    say(shown, 'and the panel offers "Check certificate"');
    await block();
    await shot('03-tak-waiting-fingerprint');

    // 6. a wrong fingerprint is refused
    await pin('AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99');
    await page.click('#takItem [data-act="tak-check"]');
    await sleep(1500);
    say(await page.evaluate(() => MB.tak.rt.code === 'NAME_MISMATCH' && MB.tak.rt.link !== 'open'),
      'a fingerprint that is not the server\'s is refused, and nothing is pinned');

    // 7. the right one connects
    await pin(pki.server.fingerprint);
    await page.click('#takItem [data-act="tak-check"]');
    await until(() => page.evaluate(() => MB.tak.rt.link === 'open'), 'the link to open');
    say(true, 'the fingerprint the server shows is confirmed and the link opens');
    say(server.peers.length >= 1 && server.peers[server.peers.length - 1].cn === 'user1',
      'the server saw this device\'s own certificate (CN=' + (server.peers[server.peers.length - 1] || {}).cn + ')');

    // the keep-alive ping is switched on here, so that its 30 s can pass while the rest is checked
    await page.click('#takPing');
    say(await page.evaluate(() => MB.tak.conf().ping === true), 'the keep-alive ping is switched on');
    const pingAt = Date.now();

    // 8. the picture arrives: contacts, a marker and shapes, in the store and on the map
    PICTURE.forEach(xml => server.push(xml));
    await until(() => page.evaluate(() => MB.tak.items.size >= 5 && MB.tak.drawn.symbols >= 3 && MB.tak.drawn.shapes >= 2), 'the picture to be drawn');
    await until(() => page.evaluate(() => /contacts · /.test(document.getElementById('takStatus').textContent)), 'the status line to count them', 5000);
    const picture = await page.evaluate(() => ({
      items: Array.from(MB.tak.items.keys()),
      kinds: Array.from(MB.tak.items.values()).map(r => r.item.kind).sort(),
      drawn: MB.tak.drawn,
      onMap: document.querySelectorAll('.mb-tak').length,
      status: document.getElementById('takStatus').textContent,
      label: (document.querySelector('.mb-tak-label') || {}).textContent
    }));
    say(picture.items.length === 5, 'the contact, the marker and the shapes are all there: ' + picture.items.join(', '));
    say(picture.kinds.join(',') === 'circle,contact,contact,marker,polygon', 'each read as what it is: ' + picture.kinds.join(','));
    say(picture.drawn.symbols === 3 && picture.drawn.shapes === 2 && picture.onMap >= 3,
      'and they are drawn, not only stored (' + picture.drawn.symbols + ' symbols, ' + picture.drawn.shapes + ' shapes, ' + picture.onMap + ' elements)');
    say(/2 contacts · 3 markers and shapes · live/.test(picture.status), 'the status line counts them: ' + picture.status);
    await shot('04-tak-connected-contacts');

    // 9. a contact's popup, by a click on the symbol itself
    await page.locator('.mb-tak-f').first().click(); // (the friendly contact's own symbol)
    await page.waitForSelector('.mb-tak-info');
    const popup = await page.evaluate(() => ({
      uid: MB.tak.selected,
      title: document.querySelector('.mb-tak-info .mb-popup-title').textContent,
      rows: document.querySelector('.mb-tak-info .mb-datatable').textContent,
      copy: !!document.querySelector('.mb-tak-info [data-tak-copy]')
    }));
    say(popup.uid === 'SMOKE-CONTACT-1' && popup.title.includes('Smoke 1'), 'a click on a contact opens its details: ' + popup.title);
    say(/Friend · Cyan · Team Lead/.test(popup.title) && /From the stand-in server/.test(popup.rows), 'with its team, its role and its remarks');
    say(popup.copy, 'and a button to copy it into the project');
    await shot('05-tak-contact-popup');

    // 9b. the ✕ sits in the corner of the bubble, over the first line of the title: no title of any length runs
    // under it, and a bubble without one (a coordinate search) keeps its full width.
    const room = async () => page.evaluate(() => {
      const box = document.querySelector('.mb-data-popup');
      const t = box.querySelector('.mb-popup-title'), x = box.querySelector('.mb-popup-close-button');
      const r = document.createRange();
      r.selectNodeContents(t); // where the words really end, not where the box does
      const words = r.getBoundingClientRect(), tr = t.getBoundingClientRect();
      return { gap: Math.round(x.getBoundingClientRect().left - words.right), inside: Math.round(tr.right - words.right), lines: Math.round(words.height) };
    });
    const TITLES = { short: 'A1', long: 'Smoke 1 of the second platoon, on the ridge above the river bend', unbroken: 'S'.repeat(88) };
    const roomFor = {};
    for (const [what, callsign] of Object.entries(TITLES)) {
      server.push(event({ uid: 'SMOKE-CONTACT-1', type: 'a-f-G-U-C', lat: AT.lat, lon: AT.lon, hae: 35, detail: '<contact callsign="' + callsign + '"/><__group name="Cyan" role="Team Lead"/>' }));
      await until(() => page.evaluate(c => (document.querySelector('.mb-tak-info .mb-popup-title') || {}).textContent.indexOf(c) === 0, callsign), 'the title to read "' + what + '"');
      roomFor[what] = await room();
    }
    say(Object.values(roomFor).every(r => r.gap >= 0 && r.inside >= 0),
      'no title runs under the ✕, short, long or one unbroken word (' + Object.entries(roomFor).map(([k, r]) => k + ' ' + r.gap + 'px').join(', ') + ')');
    say(roomFor.unbroken.lines > roomFor.short.lines, 'an unbroken name breaks into lines instead of running out of the bubble');
    const bare = await page.evaluate(() => { // a bubble made without a ✕ (js/search.js does that)
      const d = document.createElement('div');
      d.className = 'mb-popup-box';
      d.innerHTML = '<div class="mb-popup-content-wrapper"><div class="mb-popup-content"><div class="mb-popup-title">Coordinates</div></div></div>';
      document.body.appendChild(d);
      const pad = getComputedStyle(d.querySelector('.mb-popup-title')).paddingRight;
      d.remove();
      return pad;
    });
    say(bare === '0px', 'and a bubble with no ✕ keeps its full width (' + bare + ')');
    server.push(PICTURE[0]); // (the contact is itself again for the rest of the run)
    await until(() => page.evaluate(() => (document.querySelector('.mb-tak-info .mb-popup-title') || {}).textContent.indexOf('Smoke 1') === 0), 'the contact to be itself again');

    // 10. copied into the project, from the popup's own button
    await page.click('.mb-tak-info [data-tak-copy]');
    const copied = await until(() => page.evaluate(() => {
      const f = Object.values(MB.featureLayers).find(l => l.mb.tak && l.mb.tak.uid === 'SMOKE-CONTACT-1');
      return f ? { id: f.mb.id, type: f.mb.type, tak: f.mb.tak, name: f.mb.name } : null;
    }), 'the copy to be in the project');
    say(copied.type === 'marker' && copied.name === 'Smoke 1', 'the contact is copied into the project as an ordinary object');
    say(copied.tak.uid === 'SMOKE-CONTACT-1' && copied.tak.type === 'a-f-G-U-C', 'which remembers the event it came from');

    // 11. sent from the object's own menu, and found at the server once.
    // (the contact moves on, as a contact does, so what is under the pointer is the project's own object)
    server.push(event({ uid: 'SMOKE-CONTACT-1', type: 'a-f-G-U-C', lat: AT.lat + 0.006, lon: AT.lon + 0.006, hae: 35,
      detail: '<contact callsign="Smoke 1"/><__group name="Cyan" role="Team Lead"/><track course="90.5" speed="3.5"/>' }));
    await sleep(600);
    const outUid = await page.evaluate(id => MB.tak.outEvent(MB.featureLayers[id]).uid, copied.id); // its own uid, not the teammate's
    const before = received.length;
    const at = await page.evaluate(id => {
      const p = MB.test.center(id), r = document.getElementById('map').getBoundingClientRect();
      return { x: r.left + p.x, y: r.top + p.y };
    }, copied.id);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.waitForSelector('.mb-ctx:not(.hidden)');
    say(await page.evaluate(() => Array.from(document.querySelectorAll('.mb-ctx li .lbl')).some(l => l.textContent === 'Send to TAK')),
      'the object\'s own menu offers "Send to TAK"');
    await shot('06-tak-context-menu');
    await page.click('.mb-ctx li:has(.lbl:text-is("Send to TAK"))');
    await until(() => received.length > before, 'the event to reach the server');
    await sleep(800); // (anything more that might come)
    const mine = received.slice(before).filter(x => x.includes('uid="' + outUid + '"'));
    say(mine.length === 1, 'the object is sent once, and once only (' + mine.length + ' events with its uid)');
    say(/type="a-f-G-U-C"/.test(mine[0]), 'with the type it came from TAK with');
    say(/<contact callsign="Smoke 1"\/>/.test(mine[0]), 'and its name as its callsign');
    say(outUid !== 'SMOKE-CONTACT-1', 'under this device\'s own uid, never the teammate\'s: ' + outUid);
    const echo = await page.evaluate(u => ({ drawn: MB.tak.items.has(u), items: MB.tak.items.size }), outUid);
    say(!echo.drawn && echo.items === 5, 'the server sends it back and it is not drawn a second time');

    // 12. and removed again, from the row in Properties
    const was = received.length;
    await page.click('.tabs button[data-tab="layers"]');
    await page.evaluate(id => MB.selectFeature(MB.featureLayers[id]), copied.id);
    await page.waitForSelector('#propsBody [data-tak="remove"]');
    say(await page.evaluate(() => /Sent to TAK just now/.test(document.querySelector('#propsBody .tak-props').textContent)),
      'the object\'s Properties say it was sent');
    await page.click('#propsBody [data-tak="remove"]');
    await until(() => received.length > was, 'the removal to reach the server');
    const removal = received.slice(was).join('');
    say(/type="t-x-d-d"/.test(removal) && removal.includes('uid="' + outUid + '"'), 'Remove from TAK sends a delete for that uid');

    // 13. the position goes out only once its switch is on
    await page.click('.tabs button[data-tab="data"]');
    await page.waitForSelector('#takItem');
    const positions = () => received.filter(x => /type="a-f-G-U-C"/.test(x) && /device="GenGIS"/.test(x)).length;
    say(positions() === 0, 'nothing of this device\'s own position was sent before the switch');
    await page.evaluate(at2 => { // (a fix, as the location watch would have given one; nothing else is pretended)
      MB.locate.watchId = 1;
      MB.locate.fix = { latlng: { lat: at2.lat + 0.001, lng: at2.lon + 0.001 }, accuracy: 7, at: Date.now() };
      MB.settings.tak.selfEvery = 2;
    }, AT);
    await page.click('#takSelf');
    await page.fill('#takCallsign', 'SMOKE-7');
    await page.locator('#takCallsign').press('Tab');
    await until(() => Promise.resolve(positions() > 0), 'the position to go out', 12000);
    const pos = received.filter(x => /device="GenGIS"/.test(x)).pop();
    say(/callsign="SMOKE-7"/.test(pos), 'with the switch on, this device\'s position goes out under its callsign');
    say(/uid="GenGIS-[0-9a-f]{16}"/.test(pos), 'under an id of its own that says nothing about the device');
    say(!/127\.0\.0\.1/.test(pos), 'and nothing of the server or the files is in it');

    // 14. a drone, published
    await page.evaluate(at2 => {
      // a vehicle as the MAVLink link keeps one (js/mavlink.js), without a link to hear it from
      MB.mavlink.vehicles.set(3, { sysid: 3, lat: at2.lat + 0.002, lon: at2.lon, alt: 120, gs: 12, hdg: 90, seen: Date.now(), gcs: false, trail: [], home: null });
    }, AT);
    await page.click('#takMav');
    await until(() => Promise.resolve(received.some(x => /type="a-f-A-M-F-Q"/.test(x))), 'the drone to be published', 8000);
    const drone = received.filter(x => /type="a-f-A-M-F-Q"/.test(x)).pop();
    say(/uid="GenGIS-[0-9a-f]{16}\.mav\.3"/.test(drone), 'a MAVLink vehicle is published under this device\'s id and its system number');
    say(/Alt 120 m MSL/.test(drone), 'with the altitude it reports');

    // 15. the keep-alive ping (switched on at step 7: the link sends one every 30 s)
    await until(() => Promise.resolve(received.some(x => /type="t-x-c-t"/.test(x))), 'the keep-alive ping',
      Math.max(5000, 38000 - (Date.now() - pingAt)));
    say(true, 'the keep-alive ping is sent while its switch is on (after ' + Math.round((Date.now() - pingAt) / 1000) + ' s)');

    // 16. the map turned and tilted, with everything still on it
    await page.evaluate(() => MB.test.setCamera(40, 50));
    await sleep(600);
    await shot('07-tak-turned-tilted');
    say(await page.evaluate(() => MB.tak.drawn.symbols >= 3 && MB.tak.drawn.shapes >= 2), 'turned and tilted, the picture is still drawn');
    await page.evaluate(() => MB.test.setCamera(0, 0));

    // 17. dark and light base maps (the tiles themselves are the app's business, and this run needs none of them)
    for (const [key, name] of [['cartoDark', '08-tak-dark-base'], ['osm', '09-tak-light-base']]) {
      await page.evaluate(k => MB.setBasemap(k), key);
      await sleep(900);
      await shot(name);
    }

    // 18. the whole block at a phone's width, and the certificate dialog there
    await size(390, 780);
    await sleep(700);
    await page.evaluate(() => { document.getElementById('sidebar').classList.remove('collapsed'); MB.ui.showTab('data'); });
    await page.waitForSelector('#takItem');
    const narrow = await room(); // the bubble is still open over the map, and the ✕ is still its own corner
    say(narrow.gap >= 0 && narrow.inside >= 0, 'at a phone\'s width the title keeps clear of the ✕ as well (' + narrow.gap + 'px)');
    await block();
    await shot('10-tak-phone-block');
    await page.click('#takItem [data-act="tak-cert"]');
    await page.waitForSelector('#takCertDialog:not(.hidden)');
    say(await page.evaluate(() => document.querySelectorAll('#takCertDialog .tak-cert-row').length === 2), 'the certificate dialog opens with both rows, at a phone\'s width too');
    await shot('11-tak-phone-certificate');
    await page.click('#takCertDialog [data-act="close"]');
    await size(1400, 900);
    await sleep(700);
    await page.evaluate(() => MB.ui.showTab('data'));

    // 19. the server drops the link, and the app comes back
    const connections = server.connections;
    server.dropAll();
    await until(() => page.evaluate(() => MB.tak.rt.link !== 'open'), 'the link to drop');
    await until(() => page.evaluate(() => MB.tak.rt.link === 'open'), 'the link to come back', 40000);
    say(server.connections > connections, 'the server drops the link and the app connects again by itself');
    say(await page.evaluate(() => MB.tak.items.size >= 5), 'and what it knew is still on the map');

    // 20. the server comes back with another certificate of the same CA: the pin must stop the link
    const port = server.port;
    await server.close();
    second = await start(Object.assign({}, pki, { server: certs.issue({ cn: 'takserver', san: [], ca: pki.root }) }), port);
    server = second;
    say(second.port === port, 'the server starts again with a new certificate of the same CA');
    // asked for by hand, as a person would: off and on again
    await page.click('#takItem [data-act="tak-toggle"]');
    await until(() => page.evaluate(() => MB.tak.rt.on === false), 'the switch to be off');
    await page.click('#takItem [data-act="tak-toggle"]');
    await until(() => page.evaluate(() => MB.tak.rt.code === 'PIN_CHANGED'), 'the pin to be seen as changed', 30000);
    const changed = await page.evaluate(() => ({ status: document.getElementById('takStatus').textContent, dot: MB.tak.dot()[0], link: MB.tak.rt.link }));
    say(changed.status === 'The server\'s certificate has changed. Check it before connecting.' && changed.link !== 'open',
      'and the app stops there, saying so: ' + changed.status);
    say(changed.dot === 'off', 'with no connected-looking dot');

    // 21. switched off: nothing is connected and nothing is sent
    const sent = received.length;
    await page.click('#takItem [data-act="tak-toggle"]');
    await until(() => page.evaluate(() => MB.tak.rt.on === false), 'the switch to be off');
    await sleep(2500);
    const off = await page.evaluate(() => ({
      on: MB.tak.rt.on, link: MB.tak.rt.link, items: MB.tak.items.size, drawn: MB.tak.drawn.symbols + MB.tak.drawn.shapes,
      status: document.getElementById('takStatus').textContent, dot: MB.tak.dot()[0], onMap: document.querySelectorAll('.mb-tak').length
    }));
    say(!off.on && off.link === 'off' && off.status === 'Off' && off.dot === 'off', 'switched off, the block says Off');
    say(off.items === 0 && off.drawn === 0 && off.onMap === 0, 'nothing of TAK is left on the map');
    say(second.sockets.size === 0 && received.length === sent, 'and the server has no connection from it any more');

    // 22. and the project is the project: the copied object is still there, with nothing of TAK's settings in it
    const saved = await page.evaluate(() => JSON.stringify(MB.serializeProject()));
    const project = JSON.parse(saved);
    say(project.features.length === 1 && project.features[0].tak.uid === 'SMOKE-CONTACT-1', 'the copied object is saved with the event it came from');
    say(!/127\.0\.0\.1|SMOKE-7|GenGIS-[0-9a-f]{16}/.test(saved), 'and no address, callsign or device id of TAK is anywhere in the project');

    say(errors.length === 0, 'the page raised nothing' + (errors.length ? ': ' + errors[0] : ''));
    failed = false;
  } finally {
    if (app) await app.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    if (second && second !== server) await second.close().catch(() => {});
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (e) { /* a file still held open: the system clears it */ }
    if (pictures.length) STEP.push('\n  Pictures: ' + pictures.join(', ') + '\n  in ' + path.resolve(shots));
  }
}

if (require.main === module) main().then(
  () => { console.log(STEP.join('\n')); console.log('\nThe desktop app\'s TAK link works: imported, connected after the fingerprint step, drew the picture, sent and removed an object, sent its position, a drone and the ping, came back after a drop, stopped on a changed certificate, and left nothing behind when switched off.'); },
  e => {
    console.log(STEP.join('\n'));
    console.error('\nThe TAK smoke test failed: ' + ((e && e.message) || e));
    process.exitCode = 1;
  }
);
