// A tile server of the suite's own, for the service-worker specs (tests/e2e/sw.spec.js).
//
// Those specs need tiles that really come down a wire and really go into the worker's cache, and they need to take
// the server away afterwards - which is what proves an answer came from the cache. Playwright's own routing answers
// the page, and what a service worker fetches is its own business, so a real server is the only way to be sure what
// was served from where.
//
// Any tile answers with a 1x1 PNG and the CORS header; /__hits says which paths have been asked for, in order;
// close() takes the server away. A spec may have some tiles refused (server.refuse: (z, x, y) => true, a 404 without
// the CORS header, as many real servers answer), and every answer held up (server.slow: ms). It listens on the loopback address only, on a port of its own, so nothing outside
// this machine can reach it; it is addressed by a name the specs' own block on everything outside the app's server
// lets through (the loopback address itself, or a .test name where the browser has been told to resolve those here).
'use strict';
const http = require('http');

// A 1x1 PNG, green at half opacity (the same pixel tests/e2e/support/app.js answers a tile request with).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

// opts.host: the name the server is addressed by (the loopback address by default).
async function tileServer(opts) {
  const host = (opts && opts.host) || '127.0.0.1';
  const hits = [];
  const sockets = new Set();
  const calls = []; // 'HEAD /', 'GET /t/3/2/1.png': the hits with how they were asked for
  const requests = []; // and the whole of each: { method, url, headers }
  const how = { refuse: null, slow: 0 };
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/__hits') {
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, CORS));
      return res.end(JSON.stringify(hits));
    }
    hits.push(path);
    calls.push(req.method + ' ' + path);
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    const t = /\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(path);
    setTimeout(() => {
      if (!t || (how.refuse && how.refuse(+t[1], +t[2], +t[3]))) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, Object.assign({ 'Content-Type': 'image/png' }, CORS));
      res.end(PNG);
    }, how.slow);
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); // this machine only, on a port free at the time
  const port = server.address().port;
  return Object.assign(how, {
    port,
    calls,
    requests,
    origin: `http://${host}:${port}`,
    url: (z, x, y) => `http://${host}:${port}/t/${z}/${x}/${y}.png`,
    hits: () => hits.slice(),
    asked: path => hits.filter(p => p === path).length,
    // Gone for good: the open connections are dropped too, or a kept-alive one would answer after this returns.
    close: () => new Promise(done => { sockets.forEach(s => s.destroy()); server.close(() => done()); })
  });
}

// The provider a spec puts in place to make the map draw this server's tiles.
const provider = origin => ({
  id: 'swtiles', name: 'Service worker tiles (test fixture)', type: 'xyz',
  url: origin + '/t/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 19, tileSize: 256,
  key: '', attribution: 'Service worker tiles (test fixture)'
});

module.exports = { tileServer, provider };
