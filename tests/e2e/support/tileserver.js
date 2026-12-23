// A tile server of the suite's own, for the service-worker specs (tests/e2e/sw.spec.js).
//
// Those specs need tiles that really come down a wire and really go into the worker's cache, and they need to take
// the server away afterwards - which is what proves an answer came from the cache. Playwright's own routing answers
// the page, and what a service worker fetches is its own business, so a real server is the only way to be sure what
// was served from where.
//
// Any path answers with a 1x1 PNG and the CORS header; /__hits says which paths have been asked for, in order;
// close() takes the server away. It listens on a port of its own, and is addressed as localhost so that the specs'
// own block on everything outside the app's server lets it through.
'use strict';
const http = require('http');

// A 1x1 PNG, green at half opacity (the same pixel tests/e2e/support/app.js answers a tile request with).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

async function tileServer() {
  const hits = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/__hits') {
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, CORS));
      return res.end(JSON.stringify(hits));
    }
    hits.push(path);
    res.writeHead(200, Object.assign({ 'Content-Type': 'image/png' }, CORS));
    res.end(PNG);
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise(done => server.listen(0, done)); // a port of its own, free at the time
  const port = server.address().port;
  return {
    // Addressed as localhost, which is what the app's own origin is in these runs.
    origin: 'http://localhost:' + port,
    url: (z, x, y) => `http://localhost:${port}/t/${z}/${x}/${y}.png`,
    hits: () => hits.slice(),
    asked: path => hits.filter(p => p === path).length,
    // Gone for good: the open connections are dropped too, or a kept-alive one would answer after this returns.
    close: () => new Promise(done => { sockets.forEach(s => s.destroy()); server.close(() => done()); })
  };
}

// The provider a spec puts in place to make the map draw this server's tiles.
const provider = origin => ({
  id: 'swtiles', name: 'Service worker tiles (test fixture)', type: 'xyz',
  url: origin + '/t/{z}/{x}/{y}.png', subdomains: 'abc', maxZoom: 19, tileSize: 256,
  key: '', attribution: 'Service worker tiles (test fixture)'
});

module.exports = { tileServer, provider };
