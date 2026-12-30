'use strict';
/* A stand-in for a TAK server's TLS input (port 8089), for the tests and for trying the app by hand
 * (scripts/fake-tak.js). It is not a TAK Server: it proves our side of the link only. It listens on 127.0.0.1
 * unless a host is given, asks for a client certificate of its own throwaway CA (tests/support/certs.js), pushes
 * whatever XML the caller gives it, and keeps what it receives. It contacts nothing. */
const tls = require('tls');
const certs = require('./certs');

// start({ host, port, san, sanMatches, requireClient, intermediate, pki, onEvent })
async function start(o) {
  const opts = o || {};
  const host = opts.host || '127.0.0.1';
  // sanMatches false: the certificate carries the name TAK Server's makeCert.sh puts in it and nothing else, so a
  // client connecting by address sees a name mismatch (the common case with a real server).
  const san = opts.san || (opts.sanMatches === false ? [] : ['takserver', 'localhost', host].filter(v => /^[\w.-]+$/.test(v)));
  const pki = opts.pki || certs.pki({ san, intermediate: !!opts.intermediate });
  const requireClient = opts.requireClient !== false;
  const server = tls.createServer({
    key: pki.server.keyPem,
    cert: pki.server.certPem + (opts.intermediate ? pki.issuer.certPem : ''),
    ca: [pki.caPem],
    requestCert: requireClient,
    rejectUnauthorized: requireClient,
    minVersion: 'TLSv1.2'
  });
  const api = {
    pki, host, port: 0, received: [], connections: 0, peers: [], errors: [],
    sockets: new Set(),
    push(xml) { api.sockets.forEach(s => { try { s.write(xml); } catch (e) { /* gone */ } }); return api.sockets.size; },
    dropAll() { api.sockets.forEach(s => s.destroy()); },
    close() { api.dropAll(); return new Promise(res => server.close(res)); }
  };
  server.on('secureConnection', sock => {
    api.connections++;
    api.sockets.add(sock);
    const cert = sock.getPeerCertificate();
    api.peers.push({ cn: (cert && cert.subject && cert.subject.CN) || '', authorized: sock.authorized });
    let text = '';
    sock.on('data', buf => {
      text += buf.toString('utf8');
      if (text.length > 4 << 20) { text = ''; return; }
      let at;
      while ((at = text.indexOf('</event>')) >= 0) {
        const one = text.slice(0, at + 8);
        text = text.slice(at + 8);
        api.received.push(one.trim());
        if (opts.onEvent) opts.onEvent(one.trim());
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => api.sockets.delete(sock));
    if (opts.greeting) sock.write(opts.greeting);
    if (opts.onConnect) opts.onConnect(sock);
  });
  server.on('tlsClientError', err => { api.errors.push(err.code || err.message); });
  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(opts.port || 0, host, res);
  });
  api.port = server.address().port;
  api.server = server;
  return api;
}

module.exports = { start };
