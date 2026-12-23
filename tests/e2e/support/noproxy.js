// A proxy that goes nowhere, for the sw-installed project (playwright.config.js, tests/e2e/sw-installed.spec.js).
//
// That project serves the app under a name that is not localhost, and a browser makes requests of its own about such
// an address - Edge hands every navigation to one to a Microsoft service to be checked. Those are the browser's own
// requests, not a page's or a context's, so no route in a spec can see them, let alone stop them. The browser is
// therefore told to send everything that is not this machine through this proxy, which connects to nothing at all
// and writes down what it was asked for; the spec reads that afterwards.
//
// What it writes down is the host, and whether the target carried any of the names it was told to watch for (the
// address the app is served under): nothing else of a request is kept, because a target can carry anything and this
// list is printed. A tunnel (CONNECT, which is what anything encrypted asks for) names only a host and a port, and
// is refused, so what would have gone through it never exists.
//
// GET /__asked answers the list - the one request it answers, so that a run can both wait for it to be up and ask it
// what it saw. Usage: node tests/e2e/support/noproxy.js [port] [name to watch for]...
'use strict';
const http = require('http');

const [portArg, ...watch] = process.argv.slice(2);
const port = +(portArg || 8139);
const asked = [];
const hostOf = target => {
  try { return new URL(/^[a-z]+:\/\//i.test(target) ? target : 'http://' + target).host; } catch (e) { return '(unreadable)'; }
};
const record = target => asked.push({
  host: hostOf(target),
  mentions: watch.filter(name => String(target).toLowerCase().includes(name.toLowerCase()))
});

const server = http.createServer((req, res) => {
  const target = req.url || '';
  if (target === '/__asked') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(asked));
  }
  record(target);
  res.writeHead(502, { 'Content-Type': 'text/plain' });
  res.end('this proxy goes nowhere');
});
server.on('connect', (req, socket) => {
  record(req.url || '');
  socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
});
server.on('clientError', (err, socket) => { socket.destroy(); });
server.listen(port, '127.0.0.1', () => console.log(`A proxy that goes nowhere, on 127.0.0.1:${port}`));
